/**
 * Dominican pesos as BillingSoft shows them: `RD$475`, `RD$5,130`, `RD$427.50`. Whole amounts have
 * no decimals; the rest keep their centavos. The same in both languages.
 */
export function formatPesos(amount: number): string {
  return new Intl.NumberFormat('es-DO', {
    style: 'currency',
    currency: 'DOP',
    minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount);
}
