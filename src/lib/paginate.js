// PostgREST caps every response (1000 rows by default, and a project can set it lower). A short
// page therefore doesn't prove the end of the data, so the first request also asks for the exact
// total and paging continues until that many rows are in hand.
//
// `makeQuery({ count })` must return a fresh, ordered query builder each time it is called; the
// order is what keeps pages from overlapping.
async function fetchAllRows(makeQuery, { pageSize = 1000 } = {}) {
  const rows = [];
  let total = null;

  for (;;) {
    const from = rows.length;
    const { data, error, count } = await makeQuery({ count: total === null }).range(
      from,
      from + pageSize - 1
    );

    if (error) throw new Error(error.message);
    if (total === null && typeof count === "number") total = count;

    const page = data || [];
    rows.push(...page);

    if (page.length === 0) break;
    if (total !== null ? rows.length >= total : page.length < pageSize) break;
  }

  return rows;
}

module.exports = { fetchAllRows };
