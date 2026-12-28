import type { Pagamento } from "./types";

// Quando só a data de pagamento foi informada, considera pago o valor total.
export function valorPagoDe(p: Pagamento): number {
  return p.valorPago ?? (p.dataPagamento ? p.valorTotal : 0);
}
