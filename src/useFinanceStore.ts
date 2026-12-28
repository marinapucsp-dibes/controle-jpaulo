import { useCallback, useEffect, useRef, useState } from "react";
import type {
  CartaoTerceiro,
  Despesa,
  FinanceData,
  Pagamento,
  Receita,
  ValeRecebimento,
  ValeUtilizacao,
} from "./types";
import {
  clearCodigoSync,
  loadAssinaturaSync,
  loadCodigoSync,
  loadData,
  newId,
  normalizeFinanceData,
  saveAssinaturaSync,
  saveCodigoSync,
  saveData,
} from "./storage";
import { assinaturaDe, decidirSync, fetchRemoteData, pushRemoteData } from "./sync";
import { addMonthsISO } from "./format";

export type NovaReceita = Omit<Receita, "id">;
export type NovaDespesa = Omit<Despesa, "id" | "groupId">;
export type NovoPagamento = Omit<Pagamento, "id" | "groupId">;
export type NovoCartaoTerceiro = Omit<CartaoTerceiro, "id" | "pagamentos">;
export type NovoValeRecebimento = Omit<ValeRecebimento, "id">;
export type NovaValeUtilizacao = Omit<ValeUtilizacao, "id">;

export type SyncStatus =
  | "desconectado"
  | "sincronizando"
  | "sincronizado"
  | "conflito"
  | "erro";

export function useFinanceStore() {
  const [data, setData] = useState<FinanceData>(() => loadData());
  const [codigoSync, setCodigoSyncState] = useState<string | null>(() =>
    loadCodigoSync()
  );
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() =>
    loadCodigoSync() ? "sincronizando" : "desconectado"
  );
  const [syncError, setSyncError] = useState<string | null>(null);
  const [conflitoSync, setConflitoSync] = useState<FinanceData | null>(null);
  // Muda para forçar uma nova sincronização sem que os dados tenham mudado.
  const [tentativaSync, setTentativaSync] = useState(0);
  const dataRef = useRef(data);
  const filaSyncRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    dataRef.current = data;
    saveData(data);
  }, [data]);

  // Sincroniza ao abrir o app e sempre que os dados mudarem. A nuvem é sempre
  // lida antes de qualquer envio: se a leitura falhar, nada é gravado nela.
  useEffect(() => {
    if (!codigoSync || conflitoSync) return;
    let cancelled = false;

    async function sincronizar(codigo: string) {
      if (cancelled) return;
      setSyncStatus("sincronizando");
      try {
        const bruto = await fetchRemoteData(codigo);
        if (cancelled) return;
        const remoto = bruto ? normalizeFinanceData(bruto) : null;
        const local = dataRef.current;
        const acao = decidirSync(local, remoto, loadAssinaturaSync());

        if (acao === "conflito") {
          setConflitoSync(remoto);
          setSyncStatus("conflito");
          setSyncError(null);
          return;
        }
        if (acao === "enviar") {
          await pushRemoteData(codigo, local);
          // Desconectou ou trocou de código durante o envio: a assinatura
          // guardada já não é deste código. Edições não mudam o código.
          if (loadCodigoSync() !== codigo) return;
          saveAssinaturaSync(assinaturaDe(local));
        } else if (remoto) {
          saveAssinaturaSync(assinaturaDe(remoto));
          if (acao === "receber") setData(remoto);
        }
        if (cancelled) return;
        setSyncStatus("sincronizado");
        setSyncError(null);
      } catch (err) {
        if (cancelled) return;
        setSyncStatus("erro");
        setSyncError(err instanceof Error ? err.message : "Erro ao sincronizar.");
      }
    }

    // Uma sincronização por vez, para um envio não atropelar o outro.
    const timer = setTimeout(() => {
      filaSyncRef.current = filaSyncRef.current.then(() => sincronizar(codigoSync));
    }, 1200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [data, codigoSync, conflitoSync, tentativaSync]);

  const checkCodigoSync = useCallback(
    (codigo: string) => fetchRemoteData(codigo),
    []
  );

  // `remoto` é o que está na nuvem agora; `usarNuvem` diz qual lado fica.
  const connectSync = useCallback(
    (codigo: string, remoto: FinanceData | null, usarNuvem: boolean) => {
      const dados = remoto ? normalizeFinanceData(remoto) : null;
      // Registrar a nuvem como "já vista" autoriza o envio por cima dela.
      saveAssinaturaSync(dados ? assinaturaDe(dados) : null);
      saveCodigoSync(codigo);
      setCodigoSyncState(codigo);
      setConflitoSync(null);
      setSyncStatus("sincronizando");
      setSyncError(null);
      if (dados && usarNuvem) setData(dados);
      setTentativaSync((n) => n + 1);
    },
    []
  );

  const retrySync = useCallback(() => {
    setSyncStatus("sincronizando");
    setTentativaSync((n) => n + 1);
  }, []);

  const disconnectSync = useCallback(() => {
    clearCodigoSync();
    saveAssinaturaSync(null);
    setCodigoSyncState(null);
    setConflitoSync(null);
    setSyncStatus("desconectado");
    setSyncError(null);
  }, []);

  const addReceita = useCallback((input: NovaReceita) => {
    setData((prev) => ({
      ...prev,
      receitas: [...prev.receitas, { ...input, id: newId() }],
    }));
  }, []);

  const updateReceita = useCallback((id: string, patch: NovaReceita) => {
    setData((prev) => ({
      ...prev,
      receitas: prev.receitas.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    }));
  }, []);

  const removeReceita = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      receitas: prev.receitas.filter((r) => r.id !== id),
    }));
  }, []);

  const addDespesa = useCallback((input: NovaDespesa) => {
    const groupId = newId();
    const entries: Despesa[] = [];

    if (input.periodicidade === "parcelado" && input.parcelaTotal) {
      const total = input.parcelaTotal;
      const atual = input.parcelaAtual ?? 1;
      for (let parcela = atual; parcela <= total; parcela++) {
        const offset = parcela - atual;
        entries.push({
          ...input,
          id: newId(),
          groupId,
          parcelaAtual: parcela,
          parcelaTotal: total,
          dataGasto: addMonthsISO(input.dataGasto, offset),
          dataVencimento: input.dataVencimento
            ? addMonthsISO(input.dataVencimento, offset)
            : undefined,
        });
      }
    } else if (input.periodicidade === "recorrente") {
      for (let offset = 0; offset < 12; offset++) {
        entries.push({
          ...input,
          id: newId(),
          groupId,
          dataGasto: addMonthsISO(input.dataGasto, offset),
          dataVencimento: input.dataVencimento
            ? addMonthsISO(input.dataVencimento, offset)
            : undefined,
        });
      }
    } else {
      entries.push({ ...input, id: newId(), groupId });
    }

    setData((prev) => ({ ...prev, despesas: [...prev.despesas, ...entries] }));
  }, []);

  type DespesaEditavel = Omit<
    Despesa,
    "id" | "groupId" | "periodicidade" | "parcelaAtual" | "parcelaTotal"
  >;

  const updateDespesa = useCallback((id: string, patch: DespesaEditavel) => {
    setData((prev) => ({
      ...prev,
      despesas: prev.despesas.map((d) =>
        d.id === id ? { ...d, ...patch } : d
      ),
    }));
  }, []);

  const removeDespesa = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      despesas: prev.despesas.filter((d) => d.id !== id),
    }));
  }, []);

  const removeDespesaGroup = useCallback((groupId: string) => {
    setData((prev) => ({
      ...prev,
      despesas: prev.despesas.filter((d) => d.groupId !== groupId),
    }));
  }, []);

  const addPagamento = useCallback((input: NovoPagamento) => {
    const groupId = newId();
    const entries: Pagamento[] = [];

    if (input.parcelado && input.parcelaTotal) {
      const total = input.parcelaTotal;
      const atual = input.parcelaAtual ?? 1;
      for (let parcela = atual; parcela <= total; parcela++) {
        const offset = parcela - atual;
        const isParcelaAtual = parcela === atual;
        entries.push({
          ...input,
          id: newId(),
          groupId,
          parcelaAtual: parcela,
          parcelaTotal: total,
          dataVencimento: addMonthsISO(input.dataVencimento, offset),
          dataPagamento: isParcelaAtual ? input.dataPagamento : undefined,
          valorPago: isParcelaAtual ? input.valorPago : undefined,
        });
      }
    } else {
      entries.push({ ...input, id: newId(), groupId });
    }

    setData((prev) => ({ ...prev, pagamentos: [...prev.pagamentos, ...entries] }));
  }, []);

  type PagamentoEditavel = Omit<
    Pagamento,
    "id" | "groupId" | "parcelado" | "parcelaAtual" | "parcelaTotal"
  >;

  const updatePagamento = useCallback((id: string, patch: PagamentoEditavel) => {
    setData((prev) => ({
      ...prev,
      pagamentos: prev.pagamentos.map((p) =>
        p.id === id ? { ...p, ...patch } : p
      ),
    }));
  }, []);

  const removePagamento = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      pagamentos: prev.pagamentos.filter((p) => p.id !== id),
    }));
  }, []);

  const removePagamentoGroup = useCallback((groupId: string) => {
    setData((prev) => ({
      ...prev,
      pagamentos: prev.pagamentos.filter((p) => p.groupId !== groupId),
    }));
  }, []);

  const addCartaoTerceiro = useCallback((input: NovoCartaoTerceiro) => {
    setData((prev) => ({
      ...prev,
      cartaoTerceiros: [
        ...prev.cartaoTerceiros,
        { ...input, id: newId(), pagamentos: [] },
      ],
    }));
  }, []);

  type CartaoTerceiroEditavel = Omit<CartaoTerceiro, "id" | "pagamentos">;

  const updateCartaoTerceiro = useCallback(
    (id: string, patch: CartaoTerceiroEditavel) => {
      setData((prev) => ({
        ...prev,
        cartaoTerceiros: prev.cartaoTerceiros.map((c) =>
          c.id === id ? { ...c, ...patch } : c
        ),
      }));
    },
    []
  );

  const removeCartaoTerceiro = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      cartaoTerceiros: prev.cartaoTerceiros.filter((c) => c.id !== id),
    }));
  }, []);

  const addCartaoTerceiroPagamento = useCallback(
    (cartaoTerceiroId: string, input: { valor: number; data: string }) => {
      setData((prev) => ({
        ...prev,
        cartaoTerceiros: prev.cartaoTerceiros.map((c) =>
          c.id === cartaoTerceiroId
            ? {
                ...c,
                pagamentos: [...c.pagamentos, { ...input, id: newId() }],
              }
            : c
        ),
      }));
    },
    []
  );

  const removeCartaoTerceiroPagamento = useCallback(
    (cartaoTerceiroId: string, pagamentoId: string) => {
      setData((prev) => ({
        ...prev,
        cartaoTerceiros: prev.cartaoTerceiros.map((c) =>
          c.id === cartaoTerceiroId
            ? {
                ...c,
                pagamentos: c.pagamentos.filter((p) => p.id !== pagamentoId),
              }
            : c
        ),
      }));
    },
    []
  );

  const addValeRecebimento = useCallback((input: NovoValeRecebimento) => {
    setData((prev) => ({
      ...prev,
      valeRecebimentos: [...prev.valeRecebimentos, { ...input, id: newId() }],
    }));
  }, []);

  const updateValeRecebimento = useCallback(
    (id: string, patch: NovoValeRecebimento) => {
      setData((prev) => ({
        ...prev,
        valeRecebimentos: prev.valeRecebimentos.map((v) =>
          v.id === id ? { ...v, ...patch } : v
        ),
      }));
    },
    []
  );

  const removeValeRecebimento = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      valeRecebimentos: prev.valeRecebimentos.filter((v) => v.id !== id),
    }));
  }, []);

  const addValeUtilizacao = useCallback((input: NovaValeUtilizacao) => {
    setData((prev) => ({
      ...prev,
      valeUtilizacoes: [...prev.valeUtilizacoes, { ...input, id: newId() }],
    }));
  }, []);

  const updateValeUtilizacao = useCallback(
    (id: string, patch: NovaValeUtilizacao) => {
      setData((prev) => ({
        ...prev,
        valeUtilizacoes: prev.valeUtilizacoes.map((v) =>
          v.id === id ? { ...v, ...patch } : v
        ),
      }));
    },
    []
  );

  const removeValeUtilizacao = useCallback((id: string) => {
    setData((prev) => ({
      ...prev,
      valeUtilizacoes: prev.valeUtilizacoes.filter((v) => v.id !== id),
    }));
  }, []);

  return {
    data,
    codigoSync,
    syncStatus,
    syncError,
    conflitoSync,
    retrySync,
    checkCodigoSync,
    connectSync,
    disconnectSync,
    addReceita,
    updateReceita,
    removeReceita,
    addDespesa,
    updateDespesa,
    removeDespesa,
    removeDespesaGroup,
    addPagamento,
    updatePagamento,
    removePagamento,
    removePagamentoGroup,
    addCartaoTerceiro,
    updateCartaoTerceiro,
    removeCartaoTerceiro,
    addCartaoTerceiroPagamento,
    removeCartaoTerceiroPagamento,
    addValeRecebimento,
    updateValeRecebimento,
    removeValeRecebimento,
    addValeUtilizacao,
    updateValeUtilizacao,
    removeValeUtilizacao,
  };
}
