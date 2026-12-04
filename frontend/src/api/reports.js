import { apiRequest } from './client'
import { reportFixture } from '../data/reportFixture'

// Set VITE_REPORT_FIXTURE=true in frontend/.env.local to use sample data before the report API is merged.
const useFixture = import.meta.env.VITE_REPORT_FIXTURE === 'true'

export function reportQuery({ serviceId, from, to }) {
  const params = new URLSearchParams()
  if (serviceId) params.set('serviceId', serviceId)
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  const query = params.toString()
  return query ? `?${query}` : ''
}

export async function getQueueActivity(filters) {
  if (useFixture) return reportFixture
  return apiRequest(`/admin/reports/queue-activity${reportQuery(filters)}`)
}
