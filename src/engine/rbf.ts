/** Wendland C2 kernel: smooth, exactly 0 beyond r = 1, and always gives a solvable system. */
export const wendland = (r: number) => (r >= 1 ? 0 : (1 - r) ** 4 * (4 * r + 1))

/** Solve A X = B for symmetric positive definite A (n×n, row-major) and k right-hand sides. */
export function solveSPD(A: Float64Array, B: Float64Array, n: number, k: number): Float64Array {
  const L = A.slice()
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = L[i * n + j]
    for (let m = 0; m < j; m++) s -= L[i * n + m] * L[j * n + m]
    if (i === j) {
      if (s <= 0) throw new Error('Warp points are degenerate')
      L[i * n + i] = Math.sqrt(s)
    } else L[i * n + j] = s / L[j * n + j]
  }
  const X = B.slice()
  for (let c = 0; c < k; c++) {
    for (let i = 0; i < n; i++) {
      let s = X[i * k + c]
      for (let m = 0; m < i; m++) s -= L[i * n + m] * X[m * k + c]
      X[i * k + c] = s / L[i * n + i]
    }
    for (let i = n - 1; i >= 0; i--) {
      let s = X[i * k + c]
      for (let m = i + 1; m < n; m++) s -= L[m * n + i] * X[m * k + c]
      X[i * k + c] = s / L[i * n + i]
    }
  }
  return X
}
