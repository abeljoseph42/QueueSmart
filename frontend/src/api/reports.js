import { apiDownload, apiRequest } from './client'
import { reportFixture } from '../data/reportFixture'

// Set VITE_REPORT_FIXTURE=true in frontend/.env.local to use sample data before the report API is merged.
const useFixture = import.meta.env.VITE_REPORT_FIXTURE === 'true'

const csvColumns = [
  'recordType', 'serviceId', 'serviceName', 'expectedDurationMinutes', 'queueStatus', 'entryId', 'customerId',
  'customerName', 'customerEmail', 'status', 'joinedAt', 'finishedAt', 'waitMinutes', 'entryCount', 'servedCount',
  'waitingCount', 'canceledCount', 'averageWaitMinutes',
]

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

function csvCell(value) {
  if (value == null) return ''
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function fixtureCsv({ summary, services, entries }) {
  const rows = [
    { recordType: 'overall', ...summary },
    ...services.map((service) => ({ recordType: 'service', ...service })),
    ...entries.map((entry) => ({ recordType: 'entry', ...entry })),
  ]
  const lines = [csvColumns.join(','), ...rows.map((row) => csvColumns.map((column) => csvCell(row[column])).join(','))]
  return new Blob([`${lines.join('\n')}\n`], { type: 'text/csv;charset=utf-8' })
}

export async function downloadQueueActivityCsv(filters) {
  const blob = useFixture
    ? fixtureCsv(reportFixture)
    : await apiDownload(`/admin/reports/queue-activity.csv${reportQuery(filters)}`)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'queue-activity.csv'
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
