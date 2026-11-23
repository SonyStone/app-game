/**
 * Builds a sparse symmetric matrix row by row, then factorizes it once so that
 * every later solve costs two triangular sweeps.
 *
 * Profile Mover solves the same Laplacian system for every pose (de Goes et al.
 * 2022, Eq. 6), so the factorization is paid once at bind time. The envelope
 * (skyline) layout stores each row from its first non-zero to the diagonal,
 * which is cheap when the unknowns are ordered along the mesh rows so that
 * neighbours stay close in index.
 */
export function createSymmetricMatrix(size: number) {
  const entries: Map<number, number>[] = Array.from({ length: size }, () => new Map());

  return {
    size,

    /** Adds `value` to entry (row, column) and its mirror. */
    add(row: number, column: number, value: number) {
      const [i, j] = row >= column ? [row, column] : [column, row];
      const rowEntries = entries[i]!;
      rowEntries.set(j, (rowEntries.get(j) ?? 0) + value);
    },

    /**
     * Factorizes the matrix as L·Lᵀ.
     *
     * @throws Error when the matrix is not positive definite, which for a
     *   Laplacian means a connected group of unknowns touches no constraint.
     */
    factorize(): EnvelopeCholesky {
      return factorizeEnvelope(size, entries);
    }
  };
}

/** A factorized symmetric positive definite matrix. */
export type EnvelopeCholesky = {
  readonly size: number;
  /** Solves A·x = b in place: `rhs` holds b on entry and x on return. */
  solveInPlace(rhs: Float64Array): void;
};

function factorizeEnvelope(size: number, entries: Map<number, number>[]): EnvelopeCholesky {
  const first = new Int32Array(size);
  const rows: Float64Array[] = [];

  for (let i = 0; i < size; i++) {
    let start = i;

    for (const j of entries[i]!.keys()) {
      start = Math.min(start, j);
    }

    first[i] = start;
    const row = new Float64Array(i - start + 1);

    for (const [j, value] of entries[i]!) {
      row[j - start] = value;
    }

    rows.push(row);
  }

  for (let i = 0; i < size; i++) {
    const rowI = rows[i]!;
    const fi = first[i]!;

    for (let j = fi; j <= i; j++) {
      const rowJ = rows[j]!;
      const fj = first[j]!;
      let sum = rowI[j - fi]!;

      for (let k = Math.max(fi, fj); k < j; k++) {
        sum -= rowI[k - fi]! * rowJ[k - fj]!;
      }

      if (j < i) {
        rowI[j - fi] = sum / rowJ[j - fj]!;
      } else {
        if (sum <= 0) {
          throw new Error(`Matrix is not positive definite at row ${i}.`);
        }

        rowI[i - fi] = Math.sqrt(sum);
      }
    }
  }

  return {
    size,
    solveInPlace(rhs) {
      for (let i = 0; i < size; i++) {
        const row = rows[i]!;
        const fi = first[i]!;
        let sum = rhs[i]!;

        for (let k = fi; k < i; k++) {
          sum -= row[k - fi]! * rhs[k]!;
        }

        rhs[i] = sum / row[i - fi]!;
      }

      for (let i = size - 1; i >= 0; i--) {
        const row = rows[i]!;
        const fi = first[i]!;
        const xi = rhs[i]! / row[i - fi]!;
        rhs[i] = xi;

        for (let k = fi; k < i; k++) {
          rhs[k] = rhs[k]! - row[k - fi]! * xi;
        }
      }
    }
  };
}
