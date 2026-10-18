// Passwords too easy to guess (Prompt 36, ASVS 2.1.7). Checked when someone SETS a password (an invite, a reset,
// platform enrolment), never at sign-in, so an older password still works until it is changed. No breach database is
// called (that would send a hash prefix to a third party, a decision for the owner: docs/security/asvs-l2.md §2): this
// refuses the passwords attackers try first.
//
//   - one of the most common passwords or base words, whatever the case, with or without digits and symbols around
//     it ("Password@123", "welcome2026", "Qwerty!!12345", "zocampus123");
//   - fewer than four different characters ("aaaaaaaaaa", "ababababab");
//   - a run along the digits or a keyboard row ("1234567890", "0987654321", "qwertyuiop", "asdfghjkl;").

// prettier-ignore
const COMMON_WORDS = new Set([
  'password', 'passw0rd', 'pass', 'passwd', 'qwerty', 'qwertyuiop', 'asdfgh', 'asdfghjkl', 'zxcvbn', 'zxcvbnm',
  'admin', 'administrator', 'welcome', 'letmein', 'iloveyou', 'loveyou', 'monkey', 'dragon', 'sunshine', 'princess',
  'football', 'cricket', 'baseball', 'superman', 'batman', 'master', 'login', 'abc', 'abcd', 'abcdef', 'abcdefgh',
  'abcdefghij', 'test', 'tester', 'testing', 'secret', 'changeme', 'default', 'user', 'guest', 'root', 'hello',
  'freedom', 'whatever', 'trustno', 'shadow', 'starwars', 'pokemon', 'google', 'facebook', 'india', 'bharat',
  'hindustan', 'mumbai', 'delhi', 'bangalore', 'bengaluru', 'chennai', 'kolkata', 'hyderabad', 'pune', 'school',
  'schoolos', 'zocampus', 'teacher', 'student', 'principal', 'parent', 'office', 'account', 'accounts', 'accountant',
  'aarambh', 'krishna', 'ganesh', 'sairam', 'jaishriram', 'omsairam', 'jaihind', 'january', 'february', 'march',
  'april', 'october', 'december', 'summer', 'winter', 'spring', 'autumn', 'monday', 'friday', 'sunday',
])

// prettier-ignore
const RUNS = [
  '01234567890', '09876543210', 'qwertyuiop', 'poiuytrewq', 'asdfghjkl', 'lkjhgfdsa', 'zxcvbnm', 'mnbvcxz',
  // Two keyboard rows at once, the way people zig-zag ("1q2w3e4r5t", "q1w2e3r4t5").
  '1q2w3e4r5t6y7u8i9o0p', 'q1w2e3r4t5y6u7i8o9p0', '1qaz2wsx3edc4rfv', 'zaq12wsxcde3',
]

/** Words in schools' names and email addresses that say nothing about one school or one person. */
// prettier-ignore
const GENERIC_CONTEXT = new Set([
  'school', 'schools', 'public', 'high', 'higher', 'model', 'central', 'english', 'medium', 'convent', 'academy',
  'international', 'senior', 'secondary', 'primary', 'vidyalaya', 'vidyalayam', 'vidya', 'mandir', 'college',
  'institute', 'trust', 'education', 'educational', 'info', 'mail', 'gmail', 'yahoo', 'outlook', 'hotmail',
  'rediffmail', 'office', 'admin', 'main', 'road', 'nagar', 'city', 'school', 'staging', 'zocampus',
])

/** The person's or the school's own words (four letters or more, generic ones left out). */
function contextWords(context: readonly (string | null | undefined)[]): string[] {
  return [
    ...new Set(
      context
        .flatMap((value) => (value ?? '').toLowerCase().split(/[^a-z]+/))
        .filter((word) => word.length >= 4 && !GENERIC_CONTEXT.has(word)),
    ),
  ]
}

/** The reason given for a password built on the person's or the school's own names (its own error code). */
export const CONTEXT_REASON = 'Don’t build your password on your own or your school’s name.'

/**
 * Why a new password is refused, or null when it is fine. `context` holds what an attacker knows about the account
 * (the person's name, email or phone, the school's name and address): a password built on one of those words
 * ("Priya@12345", "Aarambh2026") is refused too.
 */
export function weakPasswordReason(
  password: string,
  context: readonly (string | null | undefined)[] = [],
): string | null {
  const lower = password.toLowerCase()
  if (new Set(lower).size < 4) return 'Use more different characters.'
  // The letters between any digits and symbols at either end: "P@ssword#2026" → "p@ssword", "welcome2026" → "welcome".
  const core = lower.replace(/^[^a-z]+|[^a-z]+$/g, '')
  const leet = core.replace(/@/g, 'a').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/\$/g, 's')
  const common = (word: string) => COMMON_WORDS.has(word) || [2, 3].some((n) => repeats(word, n))
  // Its letters alone too ("Welcome@Welcome1" is "welcomewelcome", "pass-word 99" is "password"), when they are most
  // of it: a random "7R#o9!o2$T" spells "rot" by chance, which says nothing.
  const letters = lower.replace(/[^a-z]/g, '')
  const lettersMatter = letters.length * 2 >= [...password].length
  if (common(core) || common(leet) || (lettersMatter && common(letters))) {
    return 'That password is too common. Choose another.'
  }
  const plain = lower.replace(/[^a-z0-9]/g, '')
  // A run, with or without one extra character at either end ("123456789a", "12345678910").
  const trims = [plain, plain.slice(1), plain.slice(0, -1)]
  if (plain.length >= 6 && trims.some((t) => t.length >= 6 && RUNS.some((run) => run.includes(t)))) {
    return 'That password is too easy to guess.'
  }
  // A password of digits only, starting with a run ("12345678910"). Only when digits are all there is: "मेरापासवर्ड12"
  // keeps no Latin letters, and its "12" says nothing.
  if (/^\d{6,}$/.test(password) && RUNS.some((run) => run.includes(plain.slice(0, 8)))) {
    return 'That password is too easy to guess.'
  }
  // Built on the person's or the school's own words: what is left of its letters once those words are taken out is
  // too little to guess ("Priya@12345", "SunriseVidya2026"). A word inside another word doesn't count ("gravity" holds
  // "ravi", but plenty is left).
  const words = contextWords(context)
  if (words.length) {
    const longestFirst = [...words].sort((a, b) => b.length - a.length)
    const leftOver = (text: string) => longestFirst.reduce((rest, word) => rest.split(word).join(''), text)
    // As typed, and with the usual swaps undone ("Pr1ya" is "priya").
    const unleet = lower.replace(/@/g, 'a').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/\$/g, 's')
    for (const text of [letters, unleet.replace(/[^a-z]/g, '')]) {
      if (text.length >= 4 && text.length - leftOver(text).length >= 4 && leftOver(text).length < 4) {
        return CONTEXT_REASON
      }
    }
  }
  return null
}

/** Whether `word` is one common word written `n` times ("passwordpassword"). */
function repeats(word: string, n: number): boolean {
  if (word.length % n !== 0) return false
  const part = word.slice(0, word.length / n)
  return part.repeat(n) === word && COMMON_WORDS.has(part)
}
