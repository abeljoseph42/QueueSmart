import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { downloadQueueActivityCsv, getQueueActivity } from '../../api/reports'
import { listServices } from '../../api/services'
import { formatCentral } from '../user/appointmentTime'
import { toFailure } from './adminErrors'
import './Reports.css'

const emptyFilters = { serviceId: '', from: '', to: '' }

const minutes = (value) => (value == null ? '—' : `${value.toFixed(1)} min`)
const time = (value) => (value ? formatCentral(value) : '—')

function reportFailure(error) {
  if (error?.status === 404) return { text: 'That service was not found. Choose another service or reset the filters.', login: false }
  if (error?.status === 403) return { text: 'Only administrators can view reports. Log in with an admin account.', login: true }
  if (error?.status === 400) return { text: `These filters could not be used. ${error.message}`, login: false }
  return toFailure(error)
}

export default function Reports() {
  const [serviceOptions, setServiceOptions] = useState([])
  const [servicesFailed, setServicesFailed] = useState(false)
  const [form, setForm] = useState(emptyFilters)
  const [filters, setFilters] = useState(emptyFilters)
  const [formError, setFormError] = useState('')
  const [state, setState] = useState({ loading: true, report: null, failure: null })
  const [download, setDownload] = useState({ busy: false, failure: null })

  useEffect(() => {
    listServices().then(setServiceOptions, () => setServicesFailed(true))
  }, [])

  useEffect(() => {
    let active = true
    getQueueActivity(filters).then(
      (report) => { if (active) setState({ loading: false, report, failure: null }) },
      (error) => { if (active) setState({ loading: false, report: null, failure: reportFailure(error) }) },
    )
    return () => { active = false }
  }, [filters])

  function runReport(next) {
    setState((current) => ({ ...current, loading: true, failure: null }))
    setDownload({ busy: false, failure: null })
    setFilters(next)
  }

  async function downloadCsv() {
    setDownload({ busy: true, failure: null })
    try {
      await downloadQueueActivityCsv(filters)
      setDownload({ busy: false, failure: null })
    } catch (error) {
      setDownload({ busy: false, failure: reportFailure(error) })
    }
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

  const { loading, report, failure } = state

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
        {servicesFailed && <p className="reports__form-error reports__note">The service list could not be loaded, so only All services is available.</p>}
      </form>
      <div className="reports__toolbar">
        <p className="reports__note">Dates use Central Time and include the whole day.</p>
        <button type="button" className="button-secondary" onClick={downloadCsv} disabled={loading || !report || download.busy}>
          {download.busy ? 'Preparing CSV…' : 'Download CSV'}
        </button>
      </div>
      {download.failure && (
        <p className="field-error reports__download-error" role="alert">
          CSV download failed: {download.failure.text}{download.failure.login && <> <Link to="/login">Log in</Link></>}
        </p>
      )}

      <p className="reports__note" role="status">{loading ? 'Loading report…' : ''}</p>
      {failure && (
        <div className="card reports__failure" role="alert">
          <p className="field-error">{failure.text}</p>
          {failure.login
            ? <Link className="button" to="/login">Log in</Link>
            : <button type="button" className="button-secondary" onClick={() => runReport({ ...filters })}>Try again</button>}
        </div>
      )}
      {report && (
        <div className={loading ? 'reports__results reports__results--stale' : 'reports__results'} aria-busy={loading}>
          <ReportResults report={report} />
        </div>
      )}
    </section>
  )
}

function ReportResults({ report }) {
  const { summary, services, entries } = report
  const serviceNames = Object.fromEntries(services.map((service) => [service.serviceId, service.serviceName]))

  return (
    <>
      {summary.entryCount === 0 && <p className="card reports__empty">No visits match these filters. Try a wider date range or another service.</p>}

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
        {services.length === 0 ? (
          <p className="reports__note">No services have been created yet.</p>
        ) : (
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
        )}
      </section>

      <section className="card reports__section" aria-labelledby="reports-entries-heading">
        <h2 id="reports-entries-heading">Participation records</h2>
        {entries.length === 0 ? (
          <p className="reports__note">No visits to show.</p>
        ) : (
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
        )}
      </section>
    </>
  )
}
