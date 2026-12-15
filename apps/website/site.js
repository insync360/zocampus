// www.zocampus.in: the only script on the page. It turns the "Sign in to your school" box into the school's own
// address (<label>.zocampus.in). The rules match shared/onboarding.ts subdomainProblem, except that a school's
// training sandbox (<school>-training) may be opened too; scripts/website/__tests__/site.test.ts keeps them equal.

export const DOMAIN = 'zocampus.in'

export const RESERVED = new Set([
  'www',
  'api',
  'app',
  'admin',
  'platform',
  'static',
  'assets',
  'mail',
  'staging',
  'support',
  'help',
  'status',
  'docs',
  'billing',
  'auth',
  'login',
  'signin',
  'sign-in',
  'demo',
  'test',
  'dev',
  'cdn',
  'smtp',
  'ftp',
  'school',
  'schoolos',
])
const TRAINING = '-training'

/** What someone typed ("Parul", "parul.zocampus.in", "https://parul.zocampus.in/") as a label, or ''. */
export function labelFrom(typed) {
  let v = String(typed ?? '')
    .trim()
    .toLowerCase()
  v = v.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (v.endsWith(`.${DOMAIN}`)) v = v.slice(0, -(DOMAIN.length + 1))
  return v
}

/** Why this isn't a school address, in words for the person typing it; null when it is one. */
export function addressProblem(typed) {
  const label = labelFrom(typed)
  if (!label) return 'Enter your school’s address, for example parul.'
  // A school's training sandbox is <school>-training: the school part follows the same rules.
  const school = label.endsWith(TRAINING) ? label.slice(0, -TRAINING.length) : label
  if (school.length < 3 || school.length > 40) return 'School addresses are 3 to 40 characters long.'
  if (!/^[a-z0-9-]+$/.test(school) || school.startsWith('-') || school.endsWith('-') || school.includes('--')) {
    return 'Use only the letters, digits and hyphens in the address your school gave you.'
  }
  if (RESERVED.has(school)) return 'That isn’t a school address. Check the one your school gave you.'
  return null
}

/** https://<label>.zocampus.in/ for a valid address; null otherwise. Never anything else: no open redirect. */
export function schoolUrl(typed) {
  return addressProblem(typed) === null ? `https://${labelFrom(typed)}.${DOMAIN}/` : null
}

function wire(doc) {
  const form = doc.querySelector('[data-school-form]')
  if (!form) return
  const input = form.querySelector('input')
  const error = form.querySelector('[data-school-error]')
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const problem = addressProblem(input.value)
    if (problem) {
      error.textContent = problem
      input.setAttribute('aria-invalid', 'true')
      input.focus()
      return
    }
    window.location.assign(schoolUrl(input.value))
  })
  input.addEventListener('input', () => {
    error.textContent = ''
    input.removeAttribute('aria-invalid')
  })
}

/** "A day on ZoCampus": Parents / Teachers / Principal & office tabs (arrow keys move between them). */
function wireTabs(doc) {
  const tabs = [...doc.querySelectorAll('[role="tab"][data-tab]')]
  if (tabs.length === 0) return
  const select = (tab) => {
    for (const t of tabs) {
      const on = t === tab
      t.setAttribute('aria-selected', String(on))
      t.tabIndex = on ? 0 : -1
      doc.getElementById(t.getAttribute('aria-controls')).hidden = !on
    }
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab))
    tab.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
      if (!step) return
      const next = tabs[(i + step + tabs.length) % tabs.length]
      select(next)
      next.focus()
    })
  })
}

if (typeof document !== 'undefined') {
  wire(document)
  wireTabs(document)
}
