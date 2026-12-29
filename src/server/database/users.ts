/** Legacy projection helper; consumers still use heterogeneous SQLite rows.
 * Keep the existing contract until auth/profile repositories are migrated. */
export function publicUser(row: any) {
  if (!row) return null;
  const { password_hash, ...safe } = row;
  return safe;
}
