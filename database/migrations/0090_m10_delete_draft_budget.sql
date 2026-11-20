-- 0090 M10 owner issues (Accounts / Accounting): a draft budget and a draft expense can be deleted from the screen. Only a DRAFT can go (its lines are already deletable by the draft guard);
-- a submitted, approved or superseded budget is a record and stays. The same for a draft expense (nothing is posted for it yet).
GRANT DELETE ON finance.budget, finance.expense TO agro_app;
