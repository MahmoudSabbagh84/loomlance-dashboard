export function isBanned(u) {
  return !!u.banned_until && new Date(u.banned_until) > new Date()
}
