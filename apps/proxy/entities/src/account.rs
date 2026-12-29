use std::collections::HashMap;

use sea_orm::FromJsonQueryResult;
use sea_orm::entity::prelude::*;
use serde::{Deserialize, Serialize};

/// A subscription bought from a provider.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "accounts")]
pub struct Model {
    #[sea_orm(primary_key)]
    pub id: i64,
    #[sea_orm(column_type = "Text")]
    pub provider: String,
    #[sea_orm(column_type = "Text")]
    pub name: String,
    #[sea_orm(column_type = "JsonBinary")]
    pub limits: Limits,
    /// Monthly price in US cents; 0 is a free plan.
    pub price_cents: i64,
    pub enabled: bool,
    pub created_at: DateTimeWithTimeZone,
}

/// The plan's limits. The provider's routes name the rate buckets and the concurrency classes.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, FromJsonQueryResult)]
pub struct Limits {
    /// A call must pass every limit in its bucket's list.
    #[serde(default)]
    pub rates: HashMap<String, Vec<Rate>>,
    #[serde(default)]
    pub concurrency: HashMap<String, u32>,
    pub monthly_quota: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rate {
    pub max: u32,
    pub per_secs: u64,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {
    #[sea_orm(has_many = "super::credential::Entity")]
    Credential,
}

impl Related<super::credential::Entity> for Entity {
    fn to() -> RelationDef {
        Relation::Credential.def()
    }
}

impl ActiveModelBehavior for ActiveModel {}
