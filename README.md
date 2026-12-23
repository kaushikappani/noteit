# NoteIt ![Jwt Compatable](https://jwt.io/img/badge-compatible.svg)
Note It helps to save and sync all your notes at one place

### Live Site - [https://noteit-prod.onrender.com/notes](https://noteit-prod.onrender.com/notes)

![Home page](/UI/UI1.png)

![Home page](/UI/UI2.png)

Database Structure
![20231028_141556_Original](https://github.com/kaushikappani/noteit/assets/58048398/694e93f4-a6c0-4654-b9e1-1329a75a4cbd)


## Tech Stack  
Frontend - React       
Backend  - Nodejs
Database - MongoDB
Cache    - Redis

## Features added in this round

| Feature | Where |
|---|---|
| Full-text note search with filters (scope, label, colour, date; ranked, with snippets) | `GET /api/notes/search` — `functions/noteSearch.js`, Notes v2 search box |
| Phone formatting bar for the note editor (replaces the SunEditor toolbar under 900px) | `noteitfrontend/src/components/notesv2/MobileFormatBar.js` |
| Reminders at a place (ring when NoteIt is open within a radius; once or every time) | `location` on `POST/PUT /api/remainders`, `GET /api/remainders/places` (OpenStreetMap proxy, `functions/places.js`), `POST /api/remainders/:id/arrive`, `components/LocationReminders.js` |
| Expense from a bank / UPI message (paste, Android share target, iPhone Shortcut link) | `POST /api/expenses/import/parse` + `/save` — `functions/smsParse.js` (rules only, nothing sent to an AI service, text not stored) |
| Home dashboard | `/home` — `noteitfrontend/src/pages/Home.js` |
| App shortcuts (New note, Add expense, New reminder, Ask AI) and share-to-NoteIt | `noteitfrontend/public/manifest.json`; Profile → Shortcuts lists the deep links for iPhone Shortcuts |
| Access levels for connected AI agents (read / add and edit / everything), and "last edited by" on notes | Consent page and Profile — `mcp-server/src/access.js`, `middleware/mcpConnections.js` |
| Agents: task desk, questions with answer buttons, shared memory, rules, activity | `/agents` — `routes/agent.js`, `functions/agentDesk.js`, `config/agentModels.js`, `noteitfrontend/src/pages/Agents.js` |
| Mini apps: forms, totals and a chart, made by hand or designed by an agent | `/apps` — `routes/apps.js`, `functions/miniApps.js`, `noteitfrontend/src/components/apps/` |
| Note editor: give a note to an agent, save to agent memory, turn into a mini app; colours, alignment, quote, table, divider and date on phones | `noteitfrontend/src/components/NotesV2Detailed.js`, `components/notesv2/FormatMorePanel.js` |

Platform notes: web apps cannot read SMS or watch location in the background on either iOS or Android, and iOS Safari has no Web Share Target, so on iPhone messages are pasted (or sent through a Shortcut) and place reminders ring while the app is open.
