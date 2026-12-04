const COLUMNS = [
  'recordType', 'serviceId', 'serviceName', 'expectedDurationMinutes',
  'queueStatus', 'entryId', 'customerId', 'customerName', 'customerEmail',
  'status', 'joinedAt', 'finishedAt', 'waitMinutes', 'entryCount',
  'servedCount', 'waitingCount', 'canceledCount', 'averageWaitMinutes',
];

function escapeCell(value) {
  if (value == null) return '';

  let text = String(value);

  // Prevent spreadsheet apps from treating customer or service text as a formula.
  if (typeof value === 'string' && /^[\s]*[=+\-@]|^[\t\r\n]/.test(text)) {
    text = `'${text}`;
  }

  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function formatQueueActivityCsv({ summary, services, entries }) {
  const rows = [
    { ...summary, recordType: 'overall' },
    ...services.map(service => ({ ...service, recordType: 'service' })),
    ...entries.map(entry => ({ ...entry, recordType: 'entry' })),
  ];

  const lines = rows.map(row => COLUMNS.map(column => escapeCell(row[column])).join(','));
  return [COLUMNS.join(','), ...lines].join('\r\n') + '\r\n';
}

module.exports = { formatQueueActivityCsv };