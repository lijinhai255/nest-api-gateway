-- U0内部规则存储；不修改用户/凭证/资金，不挂HTTP，也不加载真实Go私有规则。
CREATE TABLE authorization_policy_rules (
 id BIGSERIAL PRIMARY KEY,
 ptype TEXT NOT NULL DEFAULT 'p',
 subject TEXT NOT NULL DEFAULT '',
 resource TEXT NOT NULL DEFAULT '',
 action TEXT NOT NULL DEFAULT '',
 effect TEXT NOT NULL DEFAULT '',
 legacy_scope TEXT NOT NULL DEFAULT '',
 legacy_extra TEXT NOT NULL DEFAULT '',
 source_ordinal INTEGER CHECK(source_ordinal IS NULL OR source_ordinal>=0),
 CHECK(ptype<>'p' OR(subject<>'' AND resource<>'' AND action<>'' AND effect IN('','allow','deny')))
);
CREATE INDEX authorization_policy_subject ON authorization_policy_rules(ptype,subject,resource,action);
-- Go seedDefaultPolicies：仅Admin的channel read/operate/write默认allow；Root由纯策略short-circuit。
INSERT INTO authorization_policy_rules(ptype,subject,resource,action,effect)
 VALUES('p','role:admin','channel','read','allow'),('p','role:admin','channel','operate','allow'),('p','role:admin','channel','write','allow');
