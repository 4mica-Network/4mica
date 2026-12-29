use chrono::Utc;
use entities::invocation::{self, InvocationStatus};
use entities::{account, credential};
use sea_orm::ActiveValue::{Set, Unchanged};
use sea_orm::sea_query::{Expr, OnConflict};
use sea_orm::{ActiveModelTrait, ColumnTrait, ConnectionTrait, DbErr, EntityTrait, QueryFilter};

pub struct NewInvocation<'a> {
    pub id: &'a str,
    pub seller_id: i64,
    pub provider: &'a str,
    pub payer: &'a str,
    pub method: &'a str,
    pub path: &'a str,
}

pub struct Outcome {
    pub status: InvocationStatus,
    pub credential_id: Option<i64>,
    pub upstream_status: Option<i32>,
    pub cost: Option<i64>,
    pub latency_ms: Option<i32>,
}

/// Returns false when the id was already used.
pub async fn start<C: ConnectionTrait>(conn: &C, new: NewInvocation<'_>) -> Result<bool, DbErr> {
    let model = invocation::ActiveModel {
        id: Set(new.id.to_owned()),
        seller_id: Set(new.seller_id),
        provider: Set(new.provider.to_owned()),
        payer: Set(new.payer.to_owned()),
        method: Set(new.method.to_owned()),
        path: Set(new.path.to_owned()),
        status: Set(InvocationStatus::Received),
        ..Default::default()
    };
    let inserted = invocation::Entity::insert(model)
        .on_conflict(
            OnConflict::column(invocation::Column::Id)
                .do_nothing()
                .to_owned(),
        )
        .exec_without_returning(conn)
        .await?;
    Ok(inserted == 1)
}

pub async fn finish<C: ConnectionTrait>(conn: &C, id: &str, outcome: Outcome) -> Result<(), DbErr> {
    invocation::ActiveModel {
        id: Unchanged(id.to_owned()),
        status: Set(outcome.status),
        credential_id: Set(outcome.credential_id),
        upstream_status: Set(outcome.upstream_status),
        cost: Set(outcome.cost),
        latency_ms: Set(outcome.latency_ms),
        finished_at: Set(Some(Utc::now().into())),
        ..Default::default()
    }
    .update(conn)
    .await?;
    Ok(())
}

/// Returns `None` if the call was refused before an account was picked.
pub async fn find_with_account<C: ConnectionTrait>(
    conn: &C,
    id: &str,
) -> Result<Option<(invocation::Model, account::Model)>, DbErr> {
    let Some(call) = invocation::Entity::find_by_id(id.to_owned())
        .one(conn)
        .await?
    else {
        return Ok(None);
    };
    let Some(credential_id) = call.credential_id else {
        return Ok(None);
    };
    let served = credential::Entity::find_by_id(credential_id)
        .find_also_related(account::Entity)
        .one(conn)
        .await?;
    Ok(served.and_then(|(_, account)| Some((call, account?))))
}

/// Returns false if the call failed or its cost was already reported.
pub async fn report_cost<C: ConnectionTrait>(
    conn: &C,
    id: &str,
    credits: i64,
) -> Result<bool, DbErr> {
    let updated = invocation::Entity::update_many()
        .col_expr(invocation::Column::Cost, Expr::value(credits))
        .col_expr(
            invocation::Column::CostReportedAt,
            Expr::current_timestamp(),
        )
        .filter(invocation::Column::Id.eq(id))
        .filter(invocation::Column::Status.eq(InvocationStatus::Succeeded))
        .filter(invocation::Column::CostReportedAt.is_null())
        .exec(conn)
        .await?
        .rows_affected;
    Ok(updated == 1)
}
