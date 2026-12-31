DEFINE TABLE account TYPE NORMAL SCHEMAFULL;
DEFINE FIELD handle ON TABLE account TYPE string;
DEFINE FIELD display_name ON TABLE account TYPE string;
DEFINE INDEX account_handle_uniq ON TABLE account FIELDS handle UNIQUE;

DEFINE TABLE task TYPE NORMAL SCHEMAFULL;
DEFINE FIELD owner ON TABLE task TYPE record<account>;
DEFINE FIELD title ON TABLE task TYPE string;
DEFINE FIELD notes ON TABLE task TYPE option<string>;
DEFINE FIELD done ON TABLE task TYPE bool DEFAULT false;
DEFINE FIELD priority ON TABLE task TYPE int DEFAULT 1;
DEFINE FIELD created_by ON TABLE task TYPE string DEFAULT 'app' READONLY;
DEFINE FIELD summary ON TABLE task TYPE string COMPUTED string::concat($this.title, ':', (IF $this.done { 'done' } ELSE { 'open' }));
DEFINE INDEX task_owner_title_uniq ON TABLE task FIELDS owner, title UNIQUE;

DEFINE FUNCTION fn::open_task_count($owner: record<account>) -> int { RETURN count((SELECT id FROM task WHERE owner = $owner AND done = false)) };
