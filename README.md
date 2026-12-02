# Staywell

A small Flask web app with a search form (location, nights, guests, rooms,
currency, sort order) that scrapes live results from
booking.com using Selenium and displays them in a table below the form:
accommodation name, rating, location, price per night, total price for the
stay, and currency -- with Previous/Next page controls.

Sorting ("Top picks" / price low-high / price high-low / rating high-low)
is passed straight to booking.com's own `order` query parameter, so pages
stay consistently sorted as you page through them. The mapping lives in
`scraper.SORT_OPTIONS` -- if sorting stops working, that's the first thing
to check (booking.com occasionally renames these values).

The search form now submits as a GET request, so a given search (including
page number) is a shareable/bookmarkable URL, e.g.
`/?location=Accra&days=3&people=2&rooms=1&currency=GHS&sort_by=price_low_high&page=2`.

Each page returns up to 15 stays. The scraper uses an eager browser page-load
strategy, skips images, and waits only when more lazy-loaded result cards are
needed.

When Booking.com doesn't include a property's address in its result card, the
app displays the searched location as a general-area fallback.

## Frontend (new)

`/` now serves a JavaScript frontend (`templates/app.html`, `static/app.js`,
`static/globe.js`, `static/app.css`) that calls a JSON API instead of
reloading the page:

- **Form:** location, nights, guests, rooms (with +/- steppers), currency, sort.
- **Results:** one card per stay with name, location, rating, price per night
  and total price for the whole stay. Click a card to open a side panel with an
  embedded map of the place plus Google Maps / booking.com links.
- **Globe:** a Three.js globe in the hero spins to the searched city and drops
  a pin (city lookup via OpenStreetMap Nominatim; best effort).
- Searches are mirrored in the URL, so a search can be bookmarked or shared.

API: `GET /api/search?location=Accra&days=3&people=2&rooms=1&currency=GHS&sort_by=top_picks&page=1`
returns `{ results: [...], page, per_page, has_next, message }`, or
`{ error }` with a 400/502 status.

The original server-rendered page is still available at `/classic`.

### Using it on your phone

The scraper runs on your computer, so your phone has to connect to it over
your Wi-Fi. `127.0.0.1` on a phone means the phone itself, which is why it
won't work there.

1. Run `python app.py --lan` on your computer.
2. Open the "Staywell on your phone" address it prints (e.g.
   `http://192.168.1.23:5000`) on a phone connected to the same Wi-Fi.
3. If it won't load, allow Python through Windows Defender Firewall on
   private networks.

`--lan` turns Flask's debug mode off, because the debugger must never be
reachable from other devices.


## How it works

- `app.py` — Flask app: renders the form, handles the POST, calls the scraper.
- `scraper.py` — builds a booking.com search URL from your inputs, drives a
  headless Chrome browser with Selenium, and parses each result card.
- `templates/index.html` / `static/style.css` — the page itself.

Dates aren't part of the form (per the spec, only *number of nights* is), so
the scraper defaults check-in to **tomorrow** and check-out to
`tomorrow + nights`. Change the `checkin` default in `scraper.search_booking()`
if you'd rather it search a fixed future date.

## Setup

1. Install Google Chrome if you don't already have it.
2. Create a virtual environment and install dependencies:

   ```bash
   python -m venv venv
   source venv/bin/activate   # Windows: venv\Scripts\activate
   pip install -r requirements.txt
   ```

3. Make sure a `chromedriver` matching your Chrome version is on your PATH.
   Easiest route: swap the driver creation in `scraper.py` to use
   `webdriver-manager` (already in requirements.txt):

   ```python
   from selenium.webdriver.chrome.service import Service
   from webdriver_manager.chrome import ChromeDriverManager

   driver = webdriver.Chrome(service=Service(ChromeDriverManager().install()), options=options)
   ```

4. Run the app:

   ```bash
   python app.py
   ```

5. Open `http://127.0.0.1:5000`, fill in the form, and search.

## Important caveats

- **Selectors will break.** booking.com changes its markup periodically and
  runs bot-detection. If searches start returning "No results found" even for
  places you know have availability, open the search URL in a real browser,
  inspect a result card, and update the CSS selectors in
  `scraper._parse_property_card()` and `scraper.search_booking()`.
- **Rate limiting / CAPTCHAs.** Searching too frequently or too fast can get
  your IP temporarily blocked or shown a CAPTCHA, which this script does not
  solve. Keep usage light and personal.
- **Terms of Service.** Automated scraping may conflict with booking.com's
  Terms of Service — this is built for personal/low-volume use (checking
  prices for your own trips), not commercial or high-volume scraping.
- **Pricing math.** booking.com's search-results cards usually show the
  *total* price for the whole stay (including any taxes/fees it chooses to
  show at that stage); the per-night figure here is that total divided by
  the number of nights, so it's an approximation, not necessarily the exact
  nightly rate shown deeper in the listing.
