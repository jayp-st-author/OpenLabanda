// The page works without this. It adds the filters, the search and the number of days left.
const all = (selector) => [...document.querySelectorAll(selector)];
const [rows, areas, buttons] = [all('.area tr[id]'), all('.area'), all('[data-show]')];
const find = document.getElementById('find');
let show = 'all';

function apply() {
  const words = find.value.toLowerCase().split(/\s+/);
  for (const row of rows) {
    const text = row.textContent.toLowerCase();
    row.hidden = !((show === 'all' || row.dataset.is.split(' ').includes(show)) && words.every((w) => text.includes(w)));
  }
  for (const area of areas) area.hidden = !area.querySelector('tr[id]:not([hidden])');
  for (const b of buttons) b.setAttribute('aria-pressed', b.dataset.show === show);
  document.getElementById('none').hidden = areas.some((a) => !a.hidden);
}

for (const b of buttons) b.onclick = () => { show = b.dataset.show; apply(); };
find.oninput = apply;
document.querySelector('.tools').hidden = false;

// A link to a feature or an area that the filter hides shows everything again.
document.addEventListener('click', (event) => {
  const id = event.target.closest?.('a[href^="#"]')?.hash.slice(1);
  if (!id || !document.getElementById(id)?.closest('[hidden]')) return;
  show = 'all';
  find.value = '';
  apply();
});

const left = document.getElementById('left');
const [year, month, day] = left.dataset.until.split('-');
const days = Math.ceil((new Date(year, month - 1, day) - Date.now()) / 864e5);
if (days > 0) {
  left.textContent = `${days} ${days === 1 ? 'day is' : 'days are'} left until January 22, 2027, when BandLab Studio starts to need a paid plan.`;
  document.querySelector('.map').style.setProperty('--days', days);
} else left.textContent = 'Since January 22, 2027, BandLab Studio needs a paid plan.';
