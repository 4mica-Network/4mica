use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

/// Changes each entry of `limits.rates` from one limit to a list of limits.
#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        rewrite_rates(manager, "jsonb_build_array(value)").await
    }

    /// Keeps only the first limit of each list.
    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        rewrite_rates(manager, "value -> 0").await
    }
}

async fn rewrite_rates(manager: &SchemaManager<'_>, value: &str) -> Result<(), DbErr> {
    manager
        .get_connection()
        .execute_unprepared(&format!(
            "update accounts set limits = jsonb_set(limits, '{{rates}}', (
                select coalesce(jsonb_object_agg(key, {value}), '{{}}')
                from jsonb_each(limits -> 'rates')
            )) where limits ? 'rates'"
        ))
        .await?;
    Ok(())
}
