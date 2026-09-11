import { Navigate, Route, Routes } from 'react-router-dom'
import Styleguide from '@/pages/styleguide/Styleguide'
import RoleSwitcher from '@/pages/switch/RoleSwitcher'
import Debug from '@/pages/debug/Debug'
import PlaceholderPage from '@/pages/PlaceholderPage'
import AppShell from '@/components/shell/AppShell'
import { portalPaths, type Portal } from '@/components/shell/nav'

/** Child routes for a portal: every path in its menus renders the placeholder until the real screen exists. */
function portalRoutes(portal: Portal) {
  const base = `/${portal}`
  return [
    ...portalPaths(portal).map((p) =>
      p === base ? <Route key={p} index element={<PlaceholderPage />} /> : <Route key={p} path={p.slice(base.length + 1)} element={<PlaceholderPage />} />,
    ),
    <Route key="*" path="*" element={<PlaceholderPage />} />,
  ]
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Navigate to="/switch" replace />} />
      <Route path="/switch" element={<RoleSwitcher />} />
      <Route path="/parent" element={<AppShell portal="parent" />}>
        {portalRoutes('parent')}
      </Route>
      <Route path="/staff" element={<AppShell portal="staff" />}>
        {portalRoutes('staff')}
      </Route>
      <Route path="/admin" element={<AppShell portal="admin" />}>
        {portalRoutes('admin')}
      </Route>
      <Route path="/styleguide" element={<Styleguide />} />
      <Route path="/debug" element={<Debug />} />
      <Route path="*" element={<Navigate to="/switch" replace />} />
    </Routes>
  )
}
