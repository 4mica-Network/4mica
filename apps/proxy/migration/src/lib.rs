pub use sea_orm_migration::prelude::*;

mod m20261112_000001_init;
mod m20261224_000001_cost_reported_at;
mod m20261229_000001_rate_lists;

pub struct Migrator;

#[async_trait::async_trait]
impl MigratorTrait for Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20261112_000001_init::Migration),
            Box::new(m20261224_000001_cost_reported_at::Migration),
            Box::new(m20261229_000001_rate_lists::Migration),
        ]
    }
}
