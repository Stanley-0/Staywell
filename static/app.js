// Search form -> /api/search -> result cards + map drawer.
const $ = (id) => document.getElementById(id);

const form = $('searchForm');
const btn = $('searchBtn');
const formError = $('formError');
const resultsEl = $('results');
const grid = $('stayGrid');
const statusEl = $('status');
const statusText = $('statusText');
const notice = $('notice');
const pager = $('pager');
const tpl = $('stayTemplate');

const STATUS_STEPS = [
  'Opening booking.com…',
  'Searching for available stays…',
  'Loading result cards…',
  'Reading names and prices…',
  'Almost there — booking.com can be slow…',
];

let current = null;      // last query (object)
let currentPage = 1;
let controller = null;
let statusTimer = null;
let lastGeocoded = '';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- Steppers ---------- */
document.querySelectorAll('.stepper').forEach((st) => {
  const input = st.querySelector('input');
  const min = +st.dataset.min, max = +st.dataset.max;
  st.querySelectorAll('.step').forEach((b) => b.addEventListener('click', () => {
    const v = (parseInt(input.value, 10) || min) + +b.dataset.dir;
    input.value = Math.max(min, Math.min(max, v));
  }));
});

/* ---------- Validation ---------- */
function readForm() {
  const data = Object.fromEntries(new FormData(form).entries());
  const q = {
    location: (data.location || '').trim(),
    days: parseInt(data.days, 10),
    people: parseInt(data.people, 10),
    rooms: parseInt(data.rooms, 10),
    currency: data.currency,
    sort_by: data.sort_by,
  };
  const errors = [];
  form.querySelectorAll('input').forEach((i) => i.removeAttribute('aria-invalid'));
  const bad = (id, msg) => { $(id).setAttribute('aria-invalid', 'true'); errors.push(msg); };
  if (!q.location) bad('location', 'Enter a location.');
  if (!(q.days >= 1 && q.days <= 30)) bad('days', 'Nights must be 1–30.');
  if (!(q.people >= 1 && q.people <= 20)) bad('people', 'Guests must be 1–20.');
  if (!(q.rooms >= 1 && q.rooms <= 10)) bad('rooms', 'Rooms must be 1–10.');
  if (q.rooms > q.people) bad('rooms', 'You need at least one guest per room.');
  return { q, errors };
}

/* ---------- Search ---------- */
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const { q, errors } = readForm();
  if (errors.length) {
    formError.textContent = errors.join(' ');
    formError.hidden = false;
    return;
  }
  formError.hidden = true;
  current = q;
  runSearch(1);
});

$('prevBtn').addEventListener('click', () => runSearch(currentPage - 1));
$('nextBtn').addEventListener('click', () => runSearch(currentPage + 1));

async function runSearch(page) {
  if (!current) return;
  currentPage = Math.max(1, page);
  controller?.abort();
  controller = new AbortController();

  const q = current;
  const params = new URLSearchParams({ ...q, page: currentPage });
  try { history.replaceState(null, '', `?${params}`); } catch { /* sandboxed frames */ }

  resultsEl.hidden = false;
  $('resultsTitle').textContent = q.location;
  $('resultsMeta').textContent =
    `${plural(q.days, 'night')} · ${plural(q.people, 'guest')} · ${plural(q.rooms, 'room')} · ${q.currency}`;
  notice.hidden = true;
  pager.hidden = true;
  setLoading(true);
  showSkeletons(6);
  resultsEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
  geocode(q.location);

  try {
    let res;
    try {
      res = await fetch(`/api/search?${params}`, { signal: controller.signal });
    } catch (netErr) {
      if (netErr.name === 'AbortError') throw netErr;
      throw new Error("Can't reach the Staywell server. Make sure python app.py is running on your computer and that this device is on the same Wi-Fi.");
    }
    const data = await res.json().catch(() => null);
    if (!data) throw new Error(`The search server didn't answer (status ${res.status}). Open the site from the address python app.py prints, not from a static host like GitHub Pages.`);
    if (!res.ok || data.error) throw new Error(data.error || `Server returned ${res.status}`);
    renderResults(data);
  } catch (err) {
    if (err.name === 'AbortError') return;
    grid.innerHTML = '';
    showNotice(err.message || 'Something went wrong.');
  } finally {
    if (!controller.signal.aborted) setLoading(false);
  }
}

function setLoading(on) {
  btn.disabled = on;
  btn.querySelector('.btn-label').textContent = on ? 'Searching…' : 'Search stays';
  statusEl.hidden = !on;
  clearInterval(statusTimer);
  if (on) {
    let i = 0;
    statusText.textContent = STATUS_STEPS[0];
    statusTimer = setInterval(() => {
      i = Math.min(i + 1, STATUS_STEPS.length - 1);
      statusText.textContent = STATUS_STEPS[i];
    }, 4500);
  }
}

function showNotice(msg) {
  notice.textContent = msg;
  notice.hidden = false;
}

function showSkeletons(n) {
  grid.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li');
    li.className = 'stay skeleton';
    li.innerHTML = `<div class="stay-btn">
      <div class="skel" style="width:30%;height:12px"></div>
      <div class="skel" style="width:80%;height:20px;margin-top:6px"></div>
      <div class="skel" style="width:60%;height:12px"></div>
      <div class="skel" style="width:100%;height:38px;margin-top:22px"></div></div>`;
    grid.appendChild(li);
  }
}

function renderResults(data) {
  grid.innerHTML = '';
  const results = data.results || [];
  if (!results.length) {
    showNotice(data.message || 'No stays found for that search.');
    pager.hidden = currentPage === 1;
    updatePager(false);
    return;
  }
  const offset = (currentPage - 1) * (data.per_page || results.length);
  const stayLabel = `Total · ${plural(current.days, 'night')}`;
  results.forEach((r, i) => {
    const node = tpl.content.cloneNode(true);
    node.querySelector('.stay-rank').textContent = `#${offset + i + 1}`;
    const rating = node.querySelector('.stay-rating');
    const rated = r.rating && r.rating !== 'No rating yet';
    rating.textContent = rated ? `${r.rating} / 10` : 'No rating yet';
    rating.classList.toggle('none', !rated);
    node.querySelector('.stay-name').textContent = r.name;
    node.querySelector('.stay-loc span').textContent = r.location;
    node.querySelector('.night').textContent = r.price_per_night;
    node.querySelector('.stay-label').textContent = stayLabel;
    node.querySelector('.total').textContent = r.total_price;
    node.querySelector('.stay-btn').addEventListener('click', (e) => openDrawer(r, e.currentTarget));
    grid.appendChild(node);
  });
  pager.hidden = false;
  updatePager(!!data.has_next);
}

function updatePager(hasNext) {
  $('prevBtn').disabled = currentPage <= 1;
  $('nextBtn').disabled = !hasNext;
  $('pageLabel').textContent = `Page ${currentPage}`;
}

/* ---------- Globe geocoding (best effort, city-level) ---------- */
async function geocode(place) {
  if (!window.hotelGlobe || place === lastGeocoded) return;
  lastGeocoded = place;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(place)}`;
    const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
    const [hit] = await res.json();
    if (hit) window.hotelGlobe.focus(+hit.lat, +hit.lon, place);
  } catch { /* globe just keeps spinning */ }
}

/* ---------- Drawer ---------- */
const drawer = $('drawer');
const backdrop = $('drawerBackdrop');
let returnFocus = null;

function openDrawer(r, trigger) {
  returnFocus = trigger;
  const query = `${r.name}, ${r.location}`;
  $('drawerTitle').textContent = r.name;
  $('drawerLoc').textContent = r.location;
  $('drawerRating').textContent = r.rating && r.rating !== 'No rating yet' ? `Rated ${r.rating} / 10` : 'No rating yet';
  $('drawerNight').textContent = r.price_per_night;
  $('drawerTotal').textContent = r.total_price;
  $('drawerStayLabel').textContent = `Whole stay · ${plural(current.days, 'night')}`;
  $('drawerMap').src = `https://maps.google.com/maps?q=${encodeURIComponent(query)}&z=15&output=embed`;
  $('drawerMapsLink').href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  $('drawerBookingLink').href = `https://www.booking.com/searchresults.html?ss=${encodeURIComponent(query)}`;
  backdrop.hidden = false;
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  $('drawerClose').focus();
}

function closeDrawer() {
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  backdrop.hidden = true;
  returnFocus?.focus();
}
$('drawerClose').addEventListener('click', closeDrawer);
backdrop.addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawer.classList.contains('open')) closeDrawer(); });

/* ---------- Restore a shared/bookmarked search ---------- */
(() => {
  const p = new URLSearchParams(location.search);
  if (!p.get('location')) return;
  for (const k of ['location', 'days', 'people', 'rooms', 'currency', 'sort_by']) {
    if (p.has(k) && form.elements[k]) form.elements[k].value = p.get(k);
  }
  const { q, errors } = readForm();
  if (errors.length) return;
  current = q;
  runSearch(parseInt(p.get('page'), 10) || 1);
})();
