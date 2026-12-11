from __future__ import annotations

from ..models import AssetBalanceInfo
from .ctx import ClientCtx
from .model import Asset, AssetPosition, StablecoinPosition, WithdrawalRequest


class AccountClient:
    def __init__(self, ctx: ClientCtx) -> None:
        self._ctx = ctx

    async def assets(self) -> list[AssetPosition]:
        gateway = await self._ctx.gateway()
        raw = await gateway.get_user_assets(self._ctx.signer_address)
        return [AssetPosition.from_gateway(item) for item in raw]

    async def withdrawal_request(
        self, asset: Asset | str | None = None
    ) -> WithdrawalRequest | None:
        gateway = await self._ctx.gateway()
        address = Asset.coerce(asset).address
        user = self._ctx.signer_address
        raw = await gateway.withdrawal_request(user, address)
        if not int(raw["timestamp"]):
            return None
        recipient = await gateway.withdrawal_recipient(user, address)
        return WithdrawalRequest.from_gateway(address, raw, recipient)

    async def principal_balance(self, asset: Asset | str | None = None) -> int:
        """Collateral deposited in *asset*, before any yield."""
        gateway = await self._ctx.gateway()
        return await gateway.principal_balance(
            self._ctx.signer_address, Asset.coerce(asset).address
        )

    async def withdrawable_balance(self, asset: Asset | str | None = None) -> int:
        gateway = await self._ctx.gateway()
        return await gateway.withdrawable_balance(
            self._ctx.signer_address, Asset.coerce(asset).address
        )

    async def stablecoin_position(self, token: str) -> StablecoinPosition:
        gateway = await self._ctx.gateway()
        user = self._ctx.signer_address
        token_address = Asset.erc20(token).address

        return StablecoinPosition(
            asset=token_address,
            principal=await gateway.principal_balance(user, token_address),
            guarantee_capacity=await gateway.guarantee_capacity(user, token_address),
            gross_yield=await gateway.gross_yield(user, token_address),
            protocol_yield_share=await gateway.protocol_yield_share(
                user, token_address
            ),
            user_net_yield=await gateway.user_net_yield(user, token_address),
            withdrawable_balance=await gateway.withdrawable_balance(
                user, token_address
            ),
            user_shares=await gateway.user_shares(user, token_address),
            total_user_shares=await gateway.total_user_shares(token_address),
            protocol_shares=await gateway.protocol_shares(token_address),
            pool_shares=await gateway.pool_shares(token_address),
            pool_assets=await gateway.pool_assets(token_address),
            strategy=await gateway.strategy(token_address),
        )

    async def asset_balance(
        self, asset: Asset | str | None = None
    ) -> AssetBalanceInfo | None:
        """``None`` when the signer holds nothing in *asset*. Lags the chain: a
        fresh deposit appears once core has observed and confirmed it."""
        return await self._ctx.rpc.get_user_asset_balance(
            self._ctx.signer_address, Asset.coerce(asset).address
        )
