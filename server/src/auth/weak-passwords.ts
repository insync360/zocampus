// Passwords too easy to guess (Prompt 36, ASVS 2.1.7). Checked when someone SETS a password (an invite, a reset,
// platform enrolment), never at sign-in, so an older password still works until it is changed. No breach database is
// called (that would send a hash prefix to a third party, a decision for the owner: docs/security/asvs-l2.md §2): this
// refuses the passwords attackers try first.
//
//   - one of the most common passwords or base words, whatever the case, with or without digits and symbols around
//     it ("Password@123", "welcome2026", "Qwerty!!12345", "zocampus123");
//   - fewer than four different characters ("aaaaaaaaaa", "ababababab");
//   - a run along the digits or a keyboard row ("1234567890", "0987654321", "qwertyuiop", "asdfghjkl;").

const COMMON_WORDS = new Set([
  'password',
  'passw0rd',
  'pass',
  'passwd',
  'qwerty',
  'qwertyuiop',
  'asdfgh',
  'asdfghjkl',
  'zxcvbn',
  'zxcvbnm',
  'admin',
  'administrator',
  'welcome',
  'letmein',
  'iloveyou',
  'loveyou',
  'monkey',
  'dragon',
  'sunshine',
  'princess',
  'football',
  'cricket',
  'baseball',
  'superman',
  'batman',
  'master',
  'login',
  'abc',
  'abcd',
  'abcdef',
  'abcdefgh',
  'abcdefghij',
  'test',
  'tester',
  'testing',
  'secret',
  'changeme',
  'default',
  'user',
  'guest',
  'root',
  'hello',
  'freedom',
  'whatever',
  'trustno',
  'shadow',
  'starwars',
  'pokemon',
  'google',
  'facebook',
  'india',
  'bharat',
  'hindustan',
  'mumbai',
  'delhi',
  'bangalore',
  'bengaluru',
  'chennai',
  'kolkata',
  'hyderabad',
  'pune',
  'school',
  'schoolos',
  'zocampus',
  'teacher',
  'student',
  'principal',
  'parent',
  'office',
  'account',
  'accounts',
  'accountant',
  'aarambh',
  'krishna',
  'ganesh',
  'sairam',
  'jaishriram',
  'omsairam',
  'jaihind',
  'january',
  'february',
  'march',
  'april',
  'october',
  'december',
  'summer',
  'winter',
  'spring',
  'autumn',
  'monday',
  'friday',
  'sunday',
])

const RUNS = ['01234567890', '09876543210', 'qwertyuiop', 'poiuytrewq', 'asdfghjkl', 'lkjhgfdsa', 'zxcvbnm', 'mnbvcxz']

/** Why a new password is refused, or null when it is fine. */
export function weakPasswordReason(password: string): string | null {
  const lower = password.toLowerCase()
  if (new Set(lower).size < 4) return 'Use more different characters.'
  // The letters between any digits and symbols at either end: "P@ssword#2026" → "p@ssword", "welcome2026" → "welcome".
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, '')
  const leet = core.replace(/@/g, 'a').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/\$/g, 's')
  if (COMMON_WORDS.has(core) || COMMON_WORDS.has(leet)) return 'That password is too common. Choose another.'
  const plain = lower.replace(/[^a-z0-9]/g, '')
  if (plain.length >= 6 && RUNS.some((run) => run.includes(plain))) return 'That password is too easy to guess.'
  return null
}
