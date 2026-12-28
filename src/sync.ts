import type { FinanceData } from "./types";

// JSON com as chaves em ordem fixa, para que os mesmos dados gerem sempre o
// mesmo texto, não importa a ordem em que os campos foram gravados.
function jsonEstavel(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : v
  );
}

export function assinaturaDe(data: FinanceData): string {
  const texto = jsonEstavel(data);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  return `${texto.length}-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`;
}

export function contarLancamentos(data: FinanceData | null): number {
  if (!data) return 0;
  return (
    (data.receitas?.length ?? 0) +
    (data.despesas?.length ?? 0) +
    (data.pagamentos?.length ?? 0) +
    (data.cartaoTerceiros?.length ?? 0) +
    (data.valeRecebimentos?.length ?? 0) +
    (data.valeUtilizacoes?.length ?? 0)
  );
}

export type AcaoSync = "nada" | "enviar" | "receber" | "conflito";

// Decide o que fazer com os dados do aparelho e da nuvem. Só substitui um
// lado quando ele não mudou desde a última sincronização; se os dois mudaram
// (ou não dá para saber), devolve "conflito" e quem escolhe é o usuário.
export function decidirSync(
  local: FinanceData,
  remoto: FinanceData | null,
  ultimaAssinatura: string | null
): AcaoSync {
  if (!remoto) return contarLancamentos(local) > 0 ? "enviar" : "nada";
  const aLocal = assinaturaDe(local);
  const aRemoto = assinaturaDe(remoto);
  if (aLocal === aRemoto) return "nada";
  if (ultimaAssinatura === aRemoto) return "enviar";
  if (ultimaAssinatura === aLocal) return "receber";
  if (contarLancamentos(remoto) === 0) return "enviar";
  if (ultimaAssinatura === null && contarLancamentos(local) === 0) return "receber";
  return "conflito";
}

async function parseErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    return typeof body.error === "string" ? body.error : fallback;
  } catch {
    return fallback;
  }
}

export async function fetchRemoteData(
  codigo: string
): Promise<FinanceData | null> {
  const res = await fetch(`/api/sync?codigo=${encodeURIComponent(codigo)}`);
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, "Falha ao buscar dados sincronizados.")
    );
  }
  const body = await res.json();
  return body.data ?? null;
}

export async function pushRemoteData(
  codigo: string,
  data: FinanceData
): Promise<void> {
  const res = await fetch("/api/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ codigo, data }),
  });
  if (!res.ok) {
    throw new Error(
      await parseErrorMessage(res, "Falha ao enviar dados para sincronização.")
    );
  }
}
