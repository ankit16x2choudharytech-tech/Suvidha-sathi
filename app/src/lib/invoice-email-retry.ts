export function invoiceEmailFailureState(attemptCount: number, error: unknown) {
  const errorCode = error instanceof Error ? error.message.slice(0, 80) : "INVOICE_EMAIL_FAILED";
  return {
    status: attemptCount >= 5 ? "failed" as const : "pending" as const,
    errorCode,
  };
}
