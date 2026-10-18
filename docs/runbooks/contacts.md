# On-call contacts

**To fill in before the first school goes live.** Placeholders only: no real names, numbers or addresses are in the
repository until the owner adds them (and consider keeping phone numbers in the team's password manager instead,
linked from here).

| Role | Who | How to reach | When |
| --- | --- | --- | --- |
| On call this week | `<name>` | `<phone>`, `<chat handle>` | 7:00 to 17:00 IST on school days |
| Second on call | `<name>` | `<phone>` | if the first doesn't answer in 10 minutes |
| Owner (decisions: rollback in the blackout, restore, money, legal) | `<name>` | `<phone>` | any time for a P1 or a suspected leak |
| Production deploy reviewers (two, reachable before 8 am) | `<name>`, `<name>` | GitHub notifications + `<phone>` | a rollback needs one approval |
| Each school's grievance officer (DPDP, Prompt 35) | the school's (Settings → Privacy → Contact) | | a suspected leak: [breach notification](breach-notification.md) |
| Our lawyer (DPDP notices) | `<firm>` | `<phone>` | [breach notification](breach-notification.md) (its `LAWYER:` gaps) |
| AWS account root / billing | `<name>` | | the account, the bill, support cases |
| Domain registrar account (`zocampus.in`) | `<name>` | | expiry, name servers |
| Payment gateway (each school's own account) | the school's accountant | the school | webhooks, settlements |
| Security test vendor (Prompt 36) | `<company>` | `<email>` | |

**Channels:** on-call chat `<channel>` · incident notes `<where>` · status notices: the platform console
(`/platform/support`).

**Severity, to decide how fast to call:**

- **P1**: schools can't work (the API is down, sign-in fails for everyone, wrong data shown to the wrong person).
  Call now, any hour.
- **P2**: one feature or one school is broken, with a workaround. Chat now; call between 7:00 and 17:00.
- **P3**: everything else. A ticket.
