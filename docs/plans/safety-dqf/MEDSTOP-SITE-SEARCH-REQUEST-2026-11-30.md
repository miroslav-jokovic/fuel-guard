# Request to Med-Stop — collection site search (Q-MSO5, 2026-11-30)

To send to Med-Stop's API support. One complete message; nothing to add later.

---

**Subject:** API request — phone, hours and distance in the collection site search

Hello,

We order DOT drug and alcohol tests through your API (`GET /Request/location`, then `POST /Request/new`).
Our office compares our order screen with your dashboard's wizard, and four things the wizard shows are
not in the API's answer:

1. **The site's phone number.**
2. **The site's opening hours.**
3. **The distance** from the searched ZIP or point. The endpoint description says results include "its
   approximate distance", but the rows we receive hold only `id, text, pref, name, address, city, state,
   zip, rating, requests` (checked 19 November 2026).
4. **A search radius and paging**: a `radius` (in miles) parameter, and `page` / `pagesize` as `/Request/for`
   already accepts.

Could you add these fields and parameters to `GET /Request/location`? If it is simpler, a read of one site
(for example `GET /Location/{id}`) that returns its phone and hours would also work for us.

Could you also tell us what `pref` and `rating` mean, and what scale `rating` uses?

Please also tell us when this is available, and whether the OpenAPI document (we have version 4.9.31)
will describe the new fields.

Thank you,
Silvicom
