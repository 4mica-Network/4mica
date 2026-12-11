from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from ..amounts import AmountInput, Token, format_units, parse_amount, to_base_units
from ..client.model import Asset, WithdrawReceipt
from ..errors import (
    AmountZeroError,
    GracePeriodNotElapsedError,
    NoWithdrawalRequestedError,
)
from ..utils import ValidationError, parse_address
from .models import PendingWithdrawal, WithdrawResult
from .session import NetworkSession, asset_ref


def _unlisted(address: str) -> Token:
    return Token(symbol=address, address=address, decimals=0)


async def _requested_asset(session: NetworkSession, asset: str) -> Token:
    listed = await session.try_token(asset)
    if listed is not None:
        return listed
    try:
        return _unlisted(parse_address(asset, "asset"))
    except ValidationError:
        return await session.token(asset)


def _result(
    session: NetworkSession, token: Token, receipt: WithdrawReceipt
) -> WithdrawResult:
    return WithdrawResult(
        tx_hash=receipt.tx_hash,
        route=receipt.route,
        asset=asset_ref(token),
        network=session.caip2,
        explorer_url=session.explorer_tx(receipt.tx_hash),
        recipient=receipt.recipient,
    )


async def request_withdrawal(
    session: NetworkSession, value: AmountInput, to: str | None = None
) -> WithdrawResult:
    spec = parse_amount(value)
    token = await session.token(spec.asset)
    amount = to_base_units(spec.amount, token.decimals)
    if amount == 0:
        raise AmountZeroError("withdrawal amount must be positive")
    withdraw = session.client.withdraw
    asset = Asset.coerce(token.address)
    builder = (
        withdraw.request(asset, amount)
        if to is None
        else withdraw.request_to(asset, amount, to)
    )
    return _result(session, token, await builder.send())


async def cancel_withdrawal(session: NetworkSession, asset: str) -> WithdrawResult:
    token = await _requested_asset(session, asset)
    receipt = await session.client.withdraw.cancel(Asset.coerce(token.address)).send()
    return _result(session, token, receipt)


async def finalize_withdrawal(session: NetworkSession, asset: str) -> WithdrawResult:
    token = await _requested_asset(session, asset)
    if await session.chain() is not None:
        pending = next(
            (
                w
                for w in await pending_withdrawals(session)
                if w.asset.address.lower() == token.address.lower()
            ),
            None,
        )
        if pending is None:
            raise NoWithdrawalRequestedError(
                f"no withdrawal of {token.symbol} is pending; request one with "
                "withdraw()"
            )
        if not pending.ready:
            raise GracePeriodNotElapsedError(
                f"the withdrawal of {pending.amount} {token.symbol} can be "
                f"finalized from {pending.ready_at.isoformat()}"
            )
    receipt = await session.client.withdraw.finalize(Asset.coerce(token.address)).send()
    return _result(session, token, receipt)


async def pending_withdrawals(session: NetworkSession) -> list[PendingWithdrawal]:
    account = session.client.account
    positions = [p for p in await account.assets() if p.withdrawal_request_amount != 0]
    requests = await asyncio.gather(
        *(account.withdrawal_request(p.asset) for p in positions)
    )
    now = datetime.now(timezone.utc)
    pending: list[PendingWithdrawal] = []
    for request in requests:
        if request is None:
            continue
        listed = await session.try_token(request.asset)
        asset = asset_ref(listed) if listed else _unlisted(request.asset)
        ready_at = datetime.fromtimestamp(request.ready_at, timezone.utc)
        pending.append(
            PendingWithdrawal(
                asset=asset,
                amount=format_units(request.amount, asset.decimals),
                amount_raw=request.amount,
                requested_at=datetime.fromtimestamp(request.timestamp, timezone.utc),
                ready_at=ready_at,
                ready=ready_at <= now,
                network=session.caip2,
                recipient=request.recipient or session.client.signer_address,
            )
        )
    return pending
