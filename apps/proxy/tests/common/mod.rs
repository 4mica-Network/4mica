use std::sync::OnceLock;

/// `TEST_VALKEY_URL`, emptied once per test binary so a run never sees an earlier run's counters.
/// It must select a database other than 0, which the local stack uses.
pub fn valkey_url() -> &'static str {
    static URL: OnceLock<String> = OnceLock::new();
    URL.get_or_init(|| {
        let url = std::env::var("TEST_VALKEY_URL").expect("TEST_VALKEY_URL is not set");
        let db = url
            .rsplit_once('/')
            .and_then(|(_, db)| db.parse::<u32>().ok());
        assert!(
            db.is_some_and(|db| db > 0),
            "TEST_VALKEY_URL must select a database other than 0, e.g. redis://127.0.0.1:6379/15"
        );
        let mut conn = redis::Client::open(url.as_str())
            .unwrap()
            .get_connection()
            .unwrap();
        redis::cmd("FLUSHDB").exec(&mut conn).unwrap();
        url
    })
}
