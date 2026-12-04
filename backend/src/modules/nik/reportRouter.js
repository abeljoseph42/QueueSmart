const { Router } = require('express');
const { requireRole } = require('../../middleware/auth');
const { formatQueueActivityCsv } = require('./reportCsv');
const { parseReportFilters } = require('./reportFilters');
const { createReportRepository } = require('./reportRepository');
const { createReportService } = require('./reportService');

function createReportRouter({ db, auth }) {
  const router = Router();
  const reportService = createReportService(createReportRepository(db));
  const admin = [auth, requireRole('admin')];

  function sendReport(send) {
    return (req, res) => {
      const { filters, error } = parseReportFilters(req.query);
      if (error) {
        return res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: error },
        });
      }

      const report = reportService.getQueueActivity(filters);
      if (filters.serviceId && report.services.length === 0) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Service not found.' },
        });
      }

      return send(res, report);
    };
  }

  router.get('/admin/reports/queue-activity', ...admin, sendReport((res, report) => {
    return res.json({ data: report });
  }));

  router.get('/admin/reports/queue-activity.csv', ...admin, sendReport((res, report) => {
    return res
      .set('Content-Type', 'text/csv; charset=utf-8')
      .set('Content-Disposition', 'attachment; filename="queue-activity.csv"')
      .send(formatQueueActivityCsv(report));
  }));

  return router;
}

module.exports = { createReportRouter };