function createReportRepository(db) {
  function listQueueParticipation({
    serviceId = null,
    joinedFrom = null,
    joinedBefore = null,
  } = {}) {
    return db.prepare(`
      SELECT
        entry.id AS entryId,
        credentials.id AS customerId,
        COALESCE(profile.full_name, credentials.email) AS customerName,
        credentials.email AS customerEmail,
        queue.service_id AS serviceId,
        entry.status,
        entry.joined_at AS joinedAt,
        entry.finished_at AS finishedAt
      FROM queue_entry AS entry
      JOIN queue ON queue.id = entry.queue_id
      JOIN user_credentials AS credentials ON credentials.id = entry.user_id
      LEFT JOIN user_profile AS profile ON profile.email = credentials.email
      WHERE (? IS NULL OR queue.service_id = ?)
        AND (? IS NULL OR entry.joined_at >= ?)
        AND (? IS NULL OR entry.joined_at < ?)
      ORDER BY entry.joined_at DESC, entry.id ASC
    `).all(
      serviceId, serviceId,
      joinedFrom, joinedFrom,
      joinedBefore, joinedBefore,
    );
  }

  function listReportServices(serviceId = null) {
    return db.prepare(`
        SELECT
        service.id AS serviceId,
        service.name AS serviceName,
        service.expected_duration_minutes AS expectedDurationMinutes,
        queue.status AS queueStatus
        FROM service
        JOIN queue ON queue.service_id = service.id
        WHERE (? IS NULL OR service.id = ?)
        ORDER BY service.name, service.id
    `).all(serviceId, serviceId);
}

  return { listQueueParticipation, listReportServices };
}

module.exports = { createReportRepository };