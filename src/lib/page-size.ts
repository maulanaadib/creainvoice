// src/lib/page-size.ts
// List page sizes in a CLIENT-SAFE module (feature 07 lesson: a constant
// exported from a "use client" component becomes a client reference in a
// server page → NaN → Prisma "Argument take is missing"). Every list page and
// client table imports page sizes from HERE.

/** Rows per page of the /customers and /projects lists. */
export const CUSTOMERS_PAGE_SIZE = 10;
export const PROJECTS_PAGE_SIZE = 10;
