# Website redesign (teacher feedback)

| Suggestion | What was done |
|---|---|
| 1. One organized page | `public/index.html` is a single-page shell. Every section opens inside it at its own address: `#/home`, `#/dashboard`, `#/how`, `#/docs`, `#/marketplace`, `#/receipts`, `#/blockchain`, `#/spec`, `#/tasks`, `#/provider`, `#/disputes`, `#/app`, `#/requests`. The browser Back and Forward buttons move between sections. |
| 2. Clear navigation | One sidebar (app) and one top bar (home) with the same links everywhere. The current page is highlighted. Old links such as `docs.html` or `blockchain.html#status` redirect into the shell (`public/embed.js`). |
| 3. Clear Back text | Every section except Home and Dashboard shows `← Back to Dashboard` above its title. |
| 4. Consistent design | One stylesheet (`dashboard.css`), one palette, one heading block (`.pagehead`), the same sidebar on all sections. |
| 5. No needless Back | Home and Dashboard have no Back link. |

Kept unchanged: `dashboard.js`, the Pay Now logic (`pay-now-widget.js`, now an inline card on the Dashboard), the Hardhat 31338 status text, the Ubuntu requests page logic, `seller.ts`.

Files: `index.html` (shell), `home.html` (landing), `dashboard.html` (dashboard), `embed.js`, `icons.js`, `dashboard.css`, `pay-now-widget.js`, headers of the other pages, `ubuntu-requests.html` (restyled).
