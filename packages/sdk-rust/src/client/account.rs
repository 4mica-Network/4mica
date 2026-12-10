//! Reading the signer's own balances and positions.

use alloy::{
    primitives::{Address, U256},
    signers::Signer,
};

use crate::{
    client::{
        ClientCtx,
        model::{Asset, AssetBalanceInfo, AssetPosition, StablecoinPosition},
    },
    error::AccountError,
};

pub struct AccountClient<S> {
    ctx: ClientCtx<S>,
}

impl<S> Clone for AccountClient<S> {
    fn clone(&self) -> Self {
        Self {
            ctx: self.ctx.clone(),
        }
    }
}

impl<S> AccountClient<S> {
    pub(super) fn new(ctx: ClientCtx<S>) -> Self {
        Self { ctx }
    }
}

impl<S> AccountClient<S>
where
    S: Signer,
{
    /// The signer's position in every asset the contract knows them by.
    pub async fn assets(&self) -> Result<Vec<AssetPosition>, AccountError> {
        let assets = self
            .ctx
            .get_contract()
            .await?
            .getUserAllAssets(self.ctx.signer_address())
            .call()
            .await
            .map_err(AccountError::from)?;

        Ok(assets.into_iter().map(|asset| asset.into()).collect())
    }

    /// Collateral deposited in `asset`, before any yield.
    pub async fn principal_balance(&self, asset: Asset) -> Result<U256, AccountError> {
        self.ctx
            .get_contract()
            .await?
            .principalBalance(self.ctx.signer_address(), asset.address())
            .call()
            .await
            .map_err(AccountError::from)
    }

    /// What the signer could withdraw from `asset` right now.
    pub async fn withdrawable_balance(&self, asset: Asset) -> Result<U256, AccountError> {
        self.ctx
            .get_contract()
            .await?
            .withdrawableBalance(self.ctx.signer_address(), asset.address())
            .call()
            .await
            .map_err(AccountError::from)
    }

    /// Where the signer's pending withdrawal request for `asset` pays out: the recipient it
    /// named, or the signer. `None` when nothing is pending.
    ///
    /// A Treasury deployed before `requestWithdrawalTo` has no such view and the call reverts;
    /// every request there pays the signer.
    pub async fn withdrawal_recipient(
        &self,
        asset: Asset,
    ) -> Result<Option<Address>, AccountError> {
        let recipient = self
            .ctx
            .get_contract()
            .await?
            .withdrawalRecipient(self.ctx.signer_address(), asset.address())
            .call()
            .await
            .map_err(AccountError::from)?;
        Ok((!recipient.is_zero()).then_some(recipient))
    }

    /// The signer's full position in a yield-bearing stablecoin: principal, yield and how it is
    /// split, plus the pool-level totals the split is derived from.
    pub async fn stablecoin_position(
        &self,
        token: Address,
    ) -> Result<StablecoinPosition, AccountError> {
        let signer_address = self.ctx.signer_address();
        let contract = self.ctx.get_contract().await?;

        let principal = contract
            .principalBalance(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let guarantee_capacity = contract
            .guaranteeCapacity(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let gross_yield = contract
            .grossYield(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let protocol_yield_share = contract
            .protocolYieldShare(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let user_net_yield = contract
            .userNetYield(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let withdrawable_balance = contract
            .withdrawableBalance(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let user_shares = contract
            .userShares(signer_address, token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let total_user_shares = contract
            .totalUserShares(token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let protocol_shares = contract
            .protocolShares(token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let pool_shares = contract
            .poolShares(token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let pool_assets = contract
            .poolAssets(token)
            .call()
            .await
            .map_err(AccountError::from)?;
        let strategy = contract
            .strategy(token)
            .call()
            .await
            .map_err(AccountError::from)?;

        Ok(StablecoinPosition {
            asset: token,
            principal,
            guarantee_capacity,
            gross_yield,
            protocol_yield_share,
            user_net_yield,
            withdrawable_balance,
            user_shares,
            total_user_shares,
            protocol_shares,
            pool_shares,
            pool_assets,
            strategy,
        })
    }
}

impl<S> AccountClient<S>
where
    S: Signer + Sync,
{
    /// The signer's balance in `asset` as guarantees are accounted against it, including how much
    /// is currently locked. `None` when the signer holds nothing in that asset.
    ///
    /// Lags the chain: a fresh deposit appears once it has been observed and confirmed.
    pub async fn asset_balance(
        &self,
        asset: Asset,
    ) -> Result<Option<AssetBalanceInfo>, AccountError> {
        let user_address = self.ctx.signer_address().to_string();
        self.ctx
            .rpc_proxy()
            .await?
            .get_user_asset_balance(user_address, asset.address().to_string())
            .await?
            .map(|balance| AssetBalanceInfo::try_from(balance).map_err(AccountError::Decode))
            .transpose()
    }
}
