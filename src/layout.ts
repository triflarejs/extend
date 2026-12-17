export function logLayoutWidth(): number {
  const fromStdout = process.stdout.columns;
  const fromEnv = Number(process.env.COLUMNS);
  const columns =
    fromStdout !== undefined && Number.isFinite(fromStdout) && fromStdout > 0
      ? Math.trunc(fromStdout)
      : Number.isFinite(fromEnv) && fromEnv > 0
        ? Math.trunc(fromEnv)
        : 80;
  return Math.max(1, columns - 3);
}
