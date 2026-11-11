# Security and data integrity report

- **Branch scope on the day-end preview (fixed).** `GET /pos/day-end?branchId=&businessDate=` returned the figures of any branch to a user with `pos.dayend`, ignoring the user's branch scope. It now applies the scope and answers 404 for a branch that does not exist in the franchise. Test: the `sales-api` day-end test (another franchise gets 404).
- **Escaping.** The template terms and footer are escaped in the HTML invoice (the test checks that `<b>` becomes `&lt;b&gt;`).
- **Mandatory GST fields.** The HSN column of a tax invoice stays visible whatever the template says (existing rule M03-OD-06, tested).
- **Data integrity.** No migration and no change to posting rules. Day-end summaries stored earlier keep their old keys in the database; readers normalise them.
- **Not verified:** performance (no change touches a query on a large table), concurrency of the day-end close (unchanged; covered by the existing unique constraint), cross-tenant behaviour of the printed invoice beyond the existing RLS tests.
