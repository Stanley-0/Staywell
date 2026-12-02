"""
scraper.py
----------
Selenium-based scraper for booking.com search results.

NOTE ON RELIABILITY
booking.com changes its DOM structure fairly often and actively tries to
detect/limit automated traffic (bot-detection, CAPTCHAs, rate limiting).
The CSS selectors below reflect the site's layout as of late 2025/2026 but
WILL eventually break. If results come back empty, the first thing to check
is whether the selectors in `_parse_property_card()` still match the live
HTML (open booking.com in a real browser, inspect a result card, and update
the selectors).

Also respect booking.com's Terms of Service and robots.txt. This script is
intended for personal, low-volume, non-commercial use (e.g. checking prices
for your own trips) — not for high-frequency or commercial scraping.
"""

import re
from datetime import date, timedelta
from dataclasses import dataclass, asdict
from urllib.parse import urlencode

from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.common.exceptions import TimeoutException, NoSuchElementException


BOOKING_SEARCH_URL = "https://www.booking.com/searchresults.html"

# Common booking.com currency codes the UI will offer as a dropdown.
SUPPORTED_CURRENCIES = [
    "USD", "EUR", "GBP", "GHS", "NGN", "ZAR", "CAD", "AUD", "JPY", "CNY",
]

# Sort options exposed in the UI, mapped to booking.com's "order" query
# param. These param values come from observing booking.com's own URLs and
# may need updating if the site renames them.
SORT_OPTIONS = {
    "top_picks": None,                   # default / popularity, no param sent
    "price_low_high": "price",
    "price_high_low": "price_descending",
    "rating_high_low": "bayesian_review_score",
}

RESULTS_PER_PAGE = 15


@dataclass
class AccommodationResult:
    name: str
    rating: str          # e.g. "8.4" or "No rating yet"
    location: str         # neighbourhood / district text shown on the card
    price_per_night: str  # formatted, e.g. "GHS 450"
    total_price: str      # price_per_night * nights, formatted
    currency: str
    rating_value: float = 0.0      # numeric rating, for sorting; 0 if unrated
    total_price_value: float = 0.0  # numeric total price, for sorting

    def to_dict(self):
        return asdict(self)


def _start_chrome(options):
    """
    Start Chrome, trying three ways to find a matching chromedriver:
      1. CHROMEDRIVER_PATH env var, if you point it at a chromedriver.exe yourself
      2. Selenium Manager (built into Selenium; downloads the driver automatically)
      3. webdriver-manager (fallback download, cached in ~/.wdm)
    """
    import os
    from selenium.webdriver.chrome.service import Service

    path = os.environ.get("CHROMEDRIVER_PATH")
    if path:
        return webdriver.Chrome(service=Service(path), options=options)

    try:
        return webdriver.Chrome(options=options)
    except Exception as first_error:
        try:
            from webdriver_manager.chrome import ChromeDriverManager
            return webdriver.Chrome(service=Service(ChromeDriverManager().install()), options=options)
        except Exception as second_error:
            raise RuntimeError(
                "Couldn't start Chrome. Check that Google Chrome is installed, run "
                "'pip install -U selenium webdriver-manager', and make sure this computer "
                "can reach the internet to download chromedriver. "
                f"(Selenium Manager: {first_error.__class__.__name__}; "
                f"webdriver-manager: {second_error})"
            ) from second_error


def _build_driver(headless: bool = True):
    options = Options()
    options.page_load_strategy = "eager"
    if headless:
        options.add_argument("--headless=new")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--disable-gpu")
    options.add_argument("--window-size=1366,900")
    options.add_experimental_option(
        "prefs", {"profile.managed_default_content_settings.images": 2}
    )
    options.add_argument(
        "user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36"
    )
    # Reduce obvious automation fingerprints
    options.add_experimental_option("excludeSwitches", ["enable-automation"])
    options.add_experimental_option("useAutomationExtension", False)
    driver = _start_chrome(options)
    driver.execute_cdp_cmd(
        "Page.addScriptToEvaluateOnNewDocument",
        {"source": "Object.defineProperty(navigator, 'webdriver', {get: () => undefined})"},
    )
    return driver


def _build_search_url(location: str, checkin: date, checkout: date,
                       adults: int, rooms: int, currency: str,
                       order: str | None = None, offset: int = 0) -> str:
    params = {
        "ss": location,
        "checkin": checkin.isoformat(),
        "checkout": checkout.isoformat(),
        "group_adults": str(adults),
        "no_rooms": str(rooms),
        "group_children": "0",
        "selected_currency": currency.upper(),
        "lang": "en-us",
    }
    if order:
        params["order"] = order
    if offset:
        params["offset"] = str(offset)
    return f"{BOOKING_SEARCH_URL}?{urlencode(params)}"


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def _dismiss_popups(driver):
    """Close cookie-consent / sign-in nag dialogs that block the page."""
    selectors = [
        "#onetrust-accept-btn-handler",
        "button[aria-label='Dismiss sign-in info.']",
        "button[aria-label='Dismiss alert.']",
    ]
    for sel in selectors:
        elements = driver.find_elements(By.CSS_SELECTOR, sel)
        if elements and elements[0].is_displayed() and elements[0].is_enabled():
            elements[0].click()


def _parse_property_card(
    card, nights: int, currency: str, fallback_location: str
) -> "AccommodationResult | None":
    """Extract fields from a single booking.com result card element."""
    try:
        name = _clean_text(card.find_element(By.CSS_SELECTOR, '[data-testid="title"]').text)
    except NoSuchElementException:
        return None

    try:
        rating = _clean_text(
            card.find_element(By.CSS_SELECTOR, '[data-testid="review-score"]').text
        )
        # review-score blocks usually contain multiple lines; keep the numeric score
        match = re.search(r"\d+(\.\d+)?", rating)
        rating = match.group(0) if match else "No rating yet"
    except NoSuchElementException:
        rating = "No rating yet"

    try:
        rating_value = float(rating)
    except ValueError:
        rating_value = 0.0

    try:
        location_text = _clean_text(
            card.find_element(By.CSS_SELECTOR, '[data-testid="address"]').text
        )
    except NoSuchElementException:
        location_text = ""
    if not location_text:
        location_text = fallback_location

    try:
        price_raw = _clean_text(
            card.find_element(By.CSS_SELECTOR, '[data-testid="price-and-discounted-price"]').text
        )
    except NoSuchElementException:
        try:
            price_raw = _clean_text(
                card.find_element(By.CSS_SELECTOR, '[data-testid="availability-rate-badge"]').text
            )
        except NoSuchElementException:
            return None

    # price_raw is usually the TOTAL stay price shown on the search results
    # page (e.g. "GHS 2,340"). Derive a per-night figure from it.
    amount_match = re.search(r"[\d,]+(\.\d+)?", price_raw)
    if not amount_match:
        return None
    total_amount = float(amount_match.group(0).replace(",", ""))
    per_night = total_amount / nights if nights else total_amount

    def fmt(amount: float) -> str:
        return f"{currency.upper()} {amount:,.2f}"

    return AccommodationResult(
        name=name,
        rating=rating,
        location=location_text,
        price_per_night=fmt(per_night),
        total_price=fmt(total_amount),
        currency=currency.upper(),
        rating_value=rating_value,
        total_price_value=total_amount,
    )


def search_booking(location: str, days: int, people: int, rooms: int,
                    currency: str, checkin: date | None = None,
                    sort_by: str = "top_picks", page: int = 1,
                    headless: bool = True, timeout: int = 20) -> list[dict]:
    """
    Run a booking.com search and return a list of result dicts with keys:
    name, rating, location, price_per_night, total_price, currency
    (plus rating_value / total_price_value for sorting).

    `days` is the length of stay. If `checkin` isn't supplied, the search
    defaults to starting tomorrow.

    `sort_by` is one of the keys in SORT_OPTIONS.
    `page` is 1-indexed and returns a fixed batch of results. The page number
    drives booking.com's `offset` query param so successive pages return the
    next batch of listings rather than repeating the first page.
    """
    if checkin is None:
        checkin = date.today() + timedelta(days=1)
    checkout = checkin + timedelta(days=days)

    order = SORT_OPTIONS.get(sort_by)
    offset = max(page - 1, 0) * RESULTS_PER_PAGE

    url = _build_search_url(
        location, checkin, checkout, people, rooms, currency,
        order=order, offset=offset,
    )

    driver = _build_driver(headless=headless)
    results: list[dict] = []
    try:
        driver.get(url)
        _dismiss_popups(driver)

        try:
            WebDriverWait(driver, timeout).until(
                EC.presence_of_element_located((By.CSS_SELECTOR, '[data-testid="property-card"]'))
            )
        except TimeoutException:
            # No results, or the page layout no longer matches our selector.
            return results

        # Lazy-loaded cards: scroll only until the fixed batch is available.
        last_count = 0
        for _ in range(6):
            cards = driver.find_elements(By.CSS_SELECTOR, '[data-testid="property-card"]')
            if len(cards) >= RESULTS_PER_PAGE or len(cards) == last_count:
                break
            last_count = len(cards)
            driver.execute_script("window.scrollBy(0, 1200);")
            try:
                WebDriverWait(driver, 1).until(
                    lambda current_driver: len(
                        current_driver.find_elements(
                            By.CSS_SELECTOR, '[data-testid="property-card"]'
                        )
                    ) > last_count
                )
            except TimeoutException:
                break

        cards = driver.find_elements(
            By.CSS_SELECTOR, '[data-testid="property-card"]'
        )[:RESULTS_PER_PAGE]
        for card in cards:
            parsed = _parse_property_card(
                card,
                nights=days,
                currency=currency,
                fallback_location=location,
            )
            if parsed:
                results.append(parsed.to_dict())

    finally:
        driver.quit()

    return results


if __name__ == "__main__":
    # Quick manual smoke test:
    #   python scraper.py "Accra, Ghana" 3 2 1 GHS
    import sys
    loc = sys.argv[1] if len(sys.argv) > 1 else "Accra, Ghana"
    d = int(sys.argv[2]) if len(sys.argv) > 2 else 3
    p = int(sys.argv[3]) if len(sys.argv) > 3 else 2
    r = int(sys.argv[4]) if len(sys.argv) > 4 else 1
    c = sys.argv[5] if len(sys.argv) > 5 else "GHS"

    for item in search_booking(loc, d, p, r, c, headless=False):
        print(item)
