export function publicUser<T extends {password_hash?:unknown}>(row:T | null | undefined): Omit<T,'password_hash'> | null {
  if (!row) return null;
  const { password_hash, ...safe } = row;
  return safe;
}
