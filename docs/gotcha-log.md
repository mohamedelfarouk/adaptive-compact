# Gotcha Log

Numbered failures and their prevention rules. Check before touching related areas.

| # | What went wrong | Prevention rule |
|---|---|---|
| G-001 | The first version counted compactions for the life of a session (8) and then refused. A long session ran out five times in four weeks, and each time a person had to reset it by hand. | A safety limit is a rate, never a count for the session's life. See DEC-005. [CC 2026-12-24] |
| G-002 | The first version kept its counts and its waiting request in the module's own variables. A reload of the add-on wipes them. | State is plain data in the session's own store; a test reloads in the middle of a request. [CC 2026-12-24] |
| G-003 | Nothing told the agent how full its context was. In real use it asked above 70 percent full in 9 of 47 runs. | The heads-up is part of the product, with fixed calm words. See DEC-006. [CC 2026-12-24] |
| G-004 | A results file of the pilot test quoted the full path of a local temporary folder. | Before a results file is committed, search it for user folders and replace the path with `<scratch>`; say so beside the results. [CC 2026-12-24] |
| G-005 | On 2026-12-06 the landscape was read as "nobody ships this". Several add-ons that do the same thing already existed, one since 2026-10-09. | Before a page says "first" or "only", search GitHub by what the thing does, not only by its name, and write the date of the search. [CC 2026-12-24] |
