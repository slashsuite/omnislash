CREATE TABLE "deploy_smoke" (
	"target" text NOT NULL,
	"sha" text NOT NULL,
	"result" text NOT NULL,
	"failed_step" text,
	"report" text,
	"at" text NOT NULL,
	CONSTRAINT "deploy_smoke_target_sha_pk" PRIMARY KEY("target","sha")
);
