import { useEffect, useState } from 'react'
import { getQueueActivity } from '../../api/reports'
import { listServices } from '../../api/services'
import { formatCentral } from '../user/appointmentTime'
import { describeError } from './adminErrors'
import './Reports.css'

const emptyFilters = { serviceId: '', from: '', to: '' }

const minutes = (value) => (value == null ? '—' : `${value.toFixed(1)} min`)
const time = (value) => (value ? formatCentral(value) : '—')

export default function Reports() {
  const [serviceOptions, setServiceOptions] = useState([])
  const [form, setForm] = useState(emptyFilters)
  const [filters, setFilters] = useState(emptyFilters)
  const [formError, setFormError] = useState('')
  const [state, setState] = useState({ loading: true, report: null, error: '' })

  useEffect(() => {
    listServices().then(setServiceOptions, () => setServiceOptions([]))
  }, [])

  useEffect(() => {
    let active = true
    getQueueActivity(filters).then(
      (report) => { if (active) setState({ loading: false, report, error: '' }) },
      (error) => { if (active) setState({ loading: false, report: null, error: describeError(error) }) },
    )
    return () => { active = false }
  }, [filters])

  function runReport(next) {
    setState((current) => ({ ...current, loading: true, error: '' }))
    setFilters(next)
  }

  function updateField(event) {
    setForm({ ...form, [event.target.name]: event.target.value })
  }

  function applyFilters(event) {
    event.preventDefault()
    if (form.from && form.to && form.from > form.to) {
      setFormError('The start date must be on or before the end date.')
      return
    }
    setFormError('')
    runReport({ ...form })
  }

  function resetFilters() {
    setForm(emptyFilters)
    setFormError('')
    runReport({ ...emptyFilters })
  }

  const { loading, report, error } = state

  return (
    <section className="reports" aria-labelledby="reports-heading">
      <header className="reports__header">
        <p className="eyebrow">Administration</p>
        <h1 id="reports-heading">Queue Activity Report</h1>
        <p>Review visits, served counts, and wait times for each service.</p>
      </header>

      <form className="card reports__filters" onSubmit={applyFilters} aria-label="Report filters">
        <div className="form-field">
          <label htmlFor="report-service">Service</label>
          <select id="report-service" name="serviceId" value={form.serviceId} onChange={updateField}>
            <option value="">All services</option>
            {serviceOptions.map((service) => (
              <option key={service.id} value={service.id}>
                {service.name}{service.isActive === false ? ' (inactive)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="form-field">
          <label htmlFor="report-from">From (joined on or after)</label>
          <input id="report-from" type="date" name="from" value={form.from} onChange={updateField} />
        </div>
        <div className="form-field">
          <label htmlFor="report-to">To (joined on or before)</label>
          <input id="report-to" type="date" name="to" value={form.to} onChange={updateField} />
        </div>
        <div className="reports__filter-actions">
          <button type="submit" disabled={loading}>Apply filters</button>
          <button type="button" className="button-secondary" onClick={resetFilters} disabled={loading}>Reset</button>
        </div>
        {formError && <p className="field-error reports__form-error" role="alert">{formError}</p>}
      </form>
      <p className="reports__note">Dates use Central Time and include the whole day.</p>

      {loading && <p className="reports__note" role="status">Loading report…</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
      {report && <ReportResults report={report} />}
    </section>
  )
}

function ReportResults({ report }) {
  const { summary, services, entries } = report
  const serviceNames = Object.fromEntries(services.map((service) => [service.serviceId, service.serviceName]))

  return (
    <>

      <section className="reports__metrics" aria-label="Report summary">
        <article className="card reports__metric">
          <h2>Visits</h2>
          <p>{summary.entryCount}</p>
        </article>
        <article className="card reports__metric">
          <h2>Served</h2>
          <p>{summary.servedCount}</p>
        </article>
        <article className="card reports__metric">
          <h2>Waiting</h2>
          <p>{summary.waitingCount}</p>
        </article>
        <article className="card reports__metric">
          <h2>Canceled</h2>
          <p>{summary.canceledCount}</p>
        </article>
        <article className="card reports__metric">
          <h2>Average time until marked served</h2>
          <p>{minutes(summary.averageWaitMinutes)}</p>
        </article>
      </section>

      <section className="card reports__section" aria-labelledby="reports-services-heading">
        <h2 id="reports-services-heading">Activity by service</h2>
        <div className="reports__table-wrap">
          <table className="reports__table">
            <thead>
              <tr>
                <th scope="col">Service</th>
                <th scope="col">Queue</th>
                <th scope="col">Expected duration</th>
                <th scope="col">Visits</th>
                <th scope="col">Served</th>
                <th scope="col">Waiting</th>
                <th scope="col">Canceled</th>
                <th scope="col">Average time until marked served</th>
              </tr>
            </thead>
            <tbody>
              {services.map((service) => (
                <tr key={service.serviceId}>
                  <th scope="row">{service.serviceName}</th>
                  <td>{service.queueStatus}</td>
                  <td>{service.expectedDurationMinutes} min</td>
                  <td>{service.entryCount}</td>
                  <td>{service.servedCount}</td>
                  <td>{service.waitingCount}</td>
                  <td>{service.canceledCount}</td>
                  <td>{minutes(service.averageWaitMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card reports__section" aria-labelledby="reports-entries-heading">
        <h2 id="reports-entries-heading">Participation records</h2>
        <div className="reports__table-wrap">
          <table className="reports__table">
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Email</th>
                <th scope="col">Service</th>
                <th scope="col">Status</th>
                <th scope="col">Joined</th>
                <th scope="col">Finished</th>
                <th scope="col">Wait</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.entryId}>
                  <th scope="row">{entry.customerName}</th>
                  <td>{entry.customerEmail}</td>
                  <td>{serviceNames[entry.serviceId] ?? entry.serviceId}</td>
                  <td>{entry.status}</td>
                  <td>{time(entry.joinedAt)}</td>
                  <td>{time(entry.finishedAt)}</td>
                  <td>{minutes(entry.waitMinutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}
