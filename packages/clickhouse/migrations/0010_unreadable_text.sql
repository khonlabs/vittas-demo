-- PostgreSQL refuses text with a NUL. The receiver replaces it since this version, but one that is stored already would
-- stop the jobs that copy errors and versions there.
-- An error without its group would stop the alerts that name it.
DELETE FROM exceptions WHERE (project_id, fingerprint) IN (SELECT project_id, fingerprint FROM error_groups WHERE position(concat(first.environment, first.service_version, latest.environment, latest.service_version, latest.service, latest.method, latest.route, latest.native, latest.span_name, latest.type, latest.message), '\0') > 0);
DELETE FROM error_groups WHERE position(concat(first.environment, first.service_version, latest.environment, latest.service_version, latest.service, latest.method, latest.route, latest.native, latest.span_name, latest.type, latest.message), '\0') > 0;
DELETE FROM service_versions WHERE position(concat(service, environment, service_version, framework), '\0') > 0;
