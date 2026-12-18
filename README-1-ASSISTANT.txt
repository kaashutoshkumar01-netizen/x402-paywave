Zip 1 of 2: AI Assistant (merge this FIRST)
- Groq first, Gemini as automatic fallback (error only when both fail)
- Markdown rendering fixed (**bold**, ### headings, tables, lists, code)
- Accurate answers: the assistant states only what Paywave really implements (tamper-evident ledger, not immutable; on-chain only if enabled)
Unzip over your project folder, then restart the seller: npm run seller. Hard refresh the browser (Ctrl+Shift+R).
Needs GROQ_API_KEY and/or GEMINI_API_KEY in .env (see .env.example). No secrets are included.

UPDATE (composer): the Assistant page now has a rounded "Reply" box with a Send arrow, a + menu (Upload or add files, Design system, Image generation, Video generation, Plugins), a microphone for voice typing, a language button (voice typing + answer language) and New chat. The old "Draw a picture" button and the long footer text were removed.
Video generation: the AI draws a 5-second animation and the browser records it as a silent WebM clip (not photo-realistic video; needs the AI key; Chrome, Edge or Firefox).
Files: text files only (up to 3, first ~3,000 characters). Plugins are built-in (live prices, system status, trust leaderboard, verify a transaction).
Not tested here: real AI answers (needs your key), voice typing with a real microphone, Safari.
