import AdminDashboard from '../pages/admin/AdminDashboard'
import QueueManagement from '../pages/admin/QueueManagement'
import Reports from '../pages/admin/Reports'

export const adminRoutes = [
  {
    path: '/admin',
    element: <AdminDashboard />,
  },
  {
    path: '/admin/queues',
    element: <QueueManagement />,
  },
  {
    path: '/admin/reports',
    element: <Reports />,
  },
]