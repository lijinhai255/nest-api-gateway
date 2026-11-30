-- Go-compatible metadata; routing/billing remain independent and historical accounting is never cascaded.
CREATE TABLE vendors (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 name VARCHAR(128) NOT NULL,
 description TEXT NOT NULL DEFAULT '', icon VARCHAR(128) NOT NULL DEFAULT '',
 status INTEGER NOT NULL DEFAULT 1, created_time BIGINT NOT NULL, updated_time BIGINT NOT NULL,
 deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX vendors_active_name ON vendors(lower(trim(name))) WHERE deleted_at IS NULL;
CREATE TABLE models (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 model_name VARCHAR(128) NOT NULL,
 description TEXT NOT NULL DEFAULT '', icon VARCHAR(128) NOT NULL DEFAULT '', tags VARCHAR(255) NOT NULL DEFAULT '',
 capabilities JSONB CHECK(capabilities IS NULL OR jsonb_typeof(capabilities)='array'),
 vendor_id BIGINT NOT NULL DEFAULT 0 CHECK(vendor_id BETWEEN 0 AND 9007199254740991),
 endpoints TEXT NOT NULL DEFAULT '', status INTEGER NOT NULL DEFAULT 1 CHECK(status IN(0,1)),
 sync_official INTEGER NOT NULL DEFAULT 1 CHECK(sync_official IN(0,1)),
 name_rule INTEGER NOT NULL DEFAULT 0 CHECK(name_rule BETWEEN 0 AND 3),
 created_time BIGINT NOT NULL, updated_time BIGINT NOT NULL, deleted_at TIMESTAMPTZ
);
-- vendor_id=0 is Go's unassigned sentinel; live references are validated under metadata advisory lock.
CREATE UNIQUE INDEX models_active_name ON models(model_name) WHERE deleted_at IS NULL;
CREATE INDEX models_vendor ON models(vendor_id) WHERE deleted_at IS NULL;
CREATE TABLE prefill_groups (
 id BIGSERIAL PRIMARY KEY CHECK(id BETWEEN 1 AND 9007199254740991),
 name VARCHAR(64) NOT NULL, type VARCHAR(32) NOT NULL, items JSONB,
 description VARCHAR(255) NOT NULL DEFAULT '', created_time BIGINT NOT NULL, updated_time BIGINT NOT NULL,
 deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX prefill_active_name ON prefill_groups(name) WHERE deleted_at IS NULL;
