// Transport fixtures (Prompt 27): the fleet and this morning's parent alerts. Routes, stops and pickup times are the
// `routes` fixture (school.ts); route fees are the fees module's `routeFees`.
import type { BusVehicle, TransportAlertEntry, TransportAlertSettings } from '../types'
import { routes } from './school'
import { students } from './students'

/**
 * One bus per route plus a spare. Nagaraj K (Route 3) is on the staff list; the other drivers and attendants are contract
 * staff. Document dates are set so the flags show: Route 2's insurance and Route 6's fitness certificate have expired;
 * Route 3's fitness, Route 4's permit and the spare's insurance fall due within 30 days.
 */
export const VEHICLES: BusVehicle[] = [
  { id: 'veh-1', number: 'KA-01-AF-4412', routeId: 'rt-1', make: 'Tata Starbus', capacity: 40, driverName: 'Mahadev S', attendantName: 'Lakshmamma R', insuranceExpiry: '2027-01-14', fitnessExpiry: '2027-02-20', permitExpiry: '2027-03-31' },
  { id: 'veh-2', number: 'KA-01-AF-4418', routeId: 'rt-2', make: 'Ashok Leyland Lynx', capacity: 36, driverName: 'Shivanna K', attendantName: 'Parvathi M', insuranceExpiry: '2026-09-05', fitnessExpiry: '2027-01-10', permitExpiry: '2027-03-31' },
  { id: 'veh-3', number: 'KA-01-AF-4423', routeId: 'rt-3', make: 'Tata Starbus', capacity: 40, driverId: 'stf-nagaraj', driverName: 'Nagaraj K', attendantName: 'Sumitra B', insuranceExpiry: '2027-04-02', fitnessExpiry: '2026-09-28', permitExpiry: '2027-03-31' },
  { id: 'veh-4', number: 'KA-01-AF-4431', routeId: 'rt-4', make: 'Eicher Skyline', capacity: 42, driverName: 'Ravi Gowda', attendantName: 'Jayamma S', insuranceExpiry: '2026-12-18', fitnessExpiry: '2027-05-06', permitExpiry: '2026-10-05' },
  { id: 'veh-5', number: 'KA-01-AF-4437', routeId: 'rt-5', make: 'Force Traveller', capacity: 26, driverName: 'Anand Kumar', attendantName: 'Rekha N', insuranceExpiry: '2027-08-30', fitnessExpiry: '2027-08-30', permitExpiry: '2027-08-30' },
  { id: 'veh-6', number: 'KA-53-AB-2290', routeId: 'rt-6', make: 'Tata Starbus', capacity: 32, driverName: 'Venkatesh P', attendantName: 'Gowramma H', insuranceExpiry: '2027-08-27', fitnessExpiry: '2026-08-31', permitExpiry: '2027-08-27' },
  { id: 'veh-7', number: 'KA-01-AF-4400', make: 'Tata Starbus (spare)', capacity: 40, driverName: 'Pool driver', attendantName: '—', insuranceExpiry: '2026-10-02', fitnessExpiry: '2027-01-15', permitExpiry: '2027-03-31' },
]

export const TRANSPORT_ALERT_DEFAULTS: TransportAlertSettings = { arrivingMinutes: 10, boarded: true, dropped: true, channel: 'app' }

const shift = (t: string, minutes: number) => {
  const total = Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) + minutes
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** This morning's alerts, newest first. Rahul's bus (Route 3) was 10 minutes from Jayanagar at 7:32 and he boarded at 7:43. */
export const TRANSPORT_ALERT_LOG: TransportAlertEntry[] = (() => {
  const log: TransportAlertEntry[] = []
  const add = (e: Omit<TransportAlertEntry, 'id'>) => log.push({ ...e, id: `al-${String(log.length + 1).padStart(2, '0')}` })
  for (const r of routes.slice(0, 4)) {
    const riders = students.filter((s) => s.routeId === r.id)
    const picked = r.id === 'rt-3' ? [...riders.filter((s) => s.id === 'stu-rahul'), ...riders.filter((s) => s.id !== 'stu-rahul').slice(0, 1)] : riders.slice(0, 2)
    for (const s of picked) {
      const stop = r.stops.find((x) => x.name === s.stopName) ?? r.stops[0]
      add({ time: shift(stop.time, -10), routeId: r.id, studentId: s.id, event: 'arriving', detail: `Bus 10 minutes from ${stop.name}`, channel: 'app' })
      add({ time: shift(stop.time, 1), routeId: r.id, studentId: s.id, event: 'boarded', detail: `Boarded at ${stop.name}`, channel: 'app' })
    }
    add({ time: shift(r.stops[r.stops.length - 1].time, 12), routeId: r.id, event: 'reached_school', detail: 'Reached school', channel: 'none' })
  }
  add({ time: '07:52', routeId: 'rt-2', event: 'delayed', detail: 'Held up at Silk Board junction, about 12 minutes late', channel: 'whatsapp' })
  return log.sort((a, b) => b.time.localeCompare(a.time))
})()
