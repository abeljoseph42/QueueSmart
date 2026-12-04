import { reportFixture } from '../../data/reportFixture'
import { formatCentral } from '../user/appointmentTime'
import './Reports.css'

const minutes = (value) => (value == null ? '—' : `${value.toFixed(1)} min`)
const time = (value) => (value ? formatCentral(value) : '—')

export default function Reports() {
  const { summary, services, entries } = reportFixture
  const serviceNames = Object.fromEntries(services.map((service) => [service.serviceId, service.serviceName]))

  return (
    <section className="reports" aria-labelledby="reports-heading">
      <header className="reports__header">
        <p className="eyebrow">Administration</p>
        <h1 id="reports-heading">Queue Activity Report</h1>
        <p>Review visits, served counts, and wait times for each service.</p>
      </header>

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
    </section>
  )
}
