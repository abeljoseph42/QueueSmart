# Final demo: setup, script, and reset

All demo data is fictional and local. Every demo account uses the password `QueueSmartDemo1`.

## 1. Set up (once per machine)

```
cd backend
npm ci
cp .env.example .env        # optional; the defaults work
cd ../frontend
npm ci
```

## 2. Seed or reset the demo data

Stop the backend first (Ctrl+C), then from `backend/`:

```
npm run demo:reset
```

This deletes the SQLite file named by `QUEUESMART_DB_PATH` (default `backend/data/queuesmart.sqlite`, plus its `-wal` and `-shm` files), runs the migrations, and seeds the demo. Run it again before each rehearsal to get the same starting state. `npm run demo:seed` does the same without deleting, and refuses to run on a database that already has data.

To keep your own development data, point the demo at a separate file:

```
QUEUESMART_DB_PATH=data/demo.sqlite npm run demo:reset
QUEUESMART_DB_PATH=data/demo.sqlite npm start
```

Then start the apps in two terminals: `npm start` in `backend/` and `npm run dev` in `frontend/`, and open http://localhost:5173.

## 3. What the seed creates

| Account | Email | Role |
| --- | --- | --- |
| Demo Administrator | demo.admin@example.com | admin |
| Riley Customer | demo.customer@example.com | customer used in the demo |
| Morgan Patel, Casey Nguyen, Jamie Rivera | demo.waiting1-3@example.com | already waiting |
| Alex Kim and 6 others | demo.history1-7@example.com | past served visits |

| Service | Duration | Queue | History | Expected estimate for Riley |
| --- | --- | --- | --- | --- |
| Academic Advising | 10 min | open, 3 waiting | 7 served visits about 1 to 1.5 hours ago, 4 minutes apart (6 qualifying gaps, median 4) | joins at position 4: about 12 min, "Based on recent queue activity" |
| Financial Aid Help | 15 min | open, 1 waiting | 1 served visit (no gaps) | joins at position 2: about 15 min, configured fallback |

Riley also has one booked Financial Aid Help appointment tomorrow at 10:00 AM Central, so the appointments page, calendar links, and notifications have data.

The waiting customers joined after the last historical serve, so the live serve-next does not add an idle gap and the median stays at 4.

History is placed relative to the time you seed, inside the estimator's 30-day window. Reseed if the data is more than a few weeks old.

## 4. Demo script

1. **Abel** logs in as demo.admin@example.com and opens Admin, then Manage Queue for Academic Advising (3 waiting, queue open).
2. **Heera** logs in as demo.customer@example.com in a private window, opens Join Queue, and joins Academic Advising. The message and Queue Status show position #4 and "Estimated wait: about 12 min" with "Based on recent queue activity".
3. **Bryan** clicks Serve Next in the admin window. Within 10 seconds (or after Refresh) Riley's Queue Status shows #3 and "Estimated wait: about 8 min". Bryan explains: the per-person pace is the median of recent gaps between serves (4 min), multiplied by the people ahead.
4. Optional: Serve Next twice more. Riley shows "You're next".
5. **Heera** joins Financial Aid Help. It shows #2 and "Estimated wait: about 15 min" with no history note: too little history, so it uses the configured duration.
6. **Nik** stops the backend (Ctrl+C) and starts it again with `npm start`. Sessions are in memory, so log in again in both windows. Riley's queue position and the served visits in the admin queue history are still there.
7. **Abel** opens Reports, filters if wanted, and exports the CSV.

## 5. Smoke checks before the demo

- Appointments page: Riley's booked appointment shows with "Add to Google Calendar" and "Download .ics".
- Notifications page: welcome, appointment booked, joined queue, and almost-ready entries appear. "Delivery unavailable" is expected without an email provider.
- Admin dashboard counts match the queues.

## 6. Rehearsal record

Checked on the A4 baseline plus this branch (before Bryan's and Nik's final branches merged):

| Step | Result |
| --- | --- |
| Reset and seed | Works; reseeding a non-empty database is refused |
| Join Academic Advising | Position 4 |
| Serve next, then status | Position 3; page updates on refresh |
| Next in line | "You're next" at position 1 |
| Fallback service | Position 2, 15 min |
| Restart backend | Old session returns 401; after login, position and served history are still there |
| Appointments, calendar links, notifications | Present for Riley |
| ETA numbers 12 and 8 with the history note | Waiting on Bryan's estimator; without it the API returns the configured 30 and 20 min. The screen was checked with the fixture preview (below) |
| Report export | Waiting on Nik's and Abel's branches (`/api/admin/reports/queue-activity` is 404 on the baseline) |

Rerun the whole script after all four branches merge.

## 7. Fixture preview (development only)

With `npm run dev`, open `/queue-status?fixture=historical` (also `afterServe`, `configured`, `next`) to see each ETA state without the backend. This preview is not available in production builds.
