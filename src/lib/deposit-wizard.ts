export type DepositStep = 1 | 2 | 3;

/** N'avance jamais sans montant valide ni moyen utilisable. */
export function nextDepositStep(step: DepositStep, amountValid: boolean, methodReady: boolean): DepositStep {
  if (step === 1 && amountValid) return 2;
  if (step === 2 && amountValid && methodReady) return 3;
  return step;
}

export function previousDepositStep(step: DepositStep): DepositStep {
  return step === 3 ? 2 : 1;
}
