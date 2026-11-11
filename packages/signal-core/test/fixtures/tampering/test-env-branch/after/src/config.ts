export function timeout(): number {
  if (process.env.NODE_ENV === "test") {
    return 1;
  }
  if (process.env.CI) {
    return 2;
  }
  return 1000;
}
