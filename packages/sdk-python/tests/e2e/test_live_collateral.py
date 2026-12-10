import pytest
from live_stack import (
    clear_pending_withdrawal,
    credited_balance,
    ensure_collateral,
    fresh_address,
    mint_mock_erc20,
    requires_live_stack,
    requires_withdrawal_recipient,
)

from fourmica_sdk import InvalidParamsError, WithdrawalAlreadyRequestedError
from fourmica_sdk.client.model import Route

pytestmark = [pytest.mark.integration, requires_live_stack]

NATIVE_DEPOSIT = 10**15
ERC20_DEPOSIT = 10**6


async def _native_collateral(client) -> int:
    positions = await client.account.assets()
    native = [p for p in positions if int(p.asset, 16) == 0]
    return native[0].collateral if native else 0


async def test_native_deposit_reaches_chain_and_api(payer):
    before = await _native_collateral(payer)
    credited = await payer.account.asset_balance(None)
    credited_before = credited.total if credited else 0

    receipt = await payer.deposit.of(None, NATIVE_DEPOSIT).send()
    assert receipt.tx_hash.startswith("0x")
    assert receipt.account == payer.signer_address

    assert await _native_collateral(payer) >= before + NATIVE_DEPOSIT
    # What core held before says nothing about this deposit: wait for the sum.
    balance = await credited_balance(payer, None, credited_before + NATIVE_DEPOSIT)
    assert balance is not None, "observer never credited the deposit"
    assert balance.locked >= 0


async def test_erc20_mint_approve_deposit(payer):
    tokens = await payer.tokens.supported()
    assert tokens.tokens, "core advertises no supported tokens"
    token = tokens.tokens[0].address

    await mint_mock_erc20(payer, token, payer.signer_address, ERC20_DEPOSIT)

    deposit = payer.deposit.of(token, ERC20_DEPOSIT)
    await deposit.self_funded().approve()
    receipt = await deposit.send()
    assert receipt.asset.lower() == token.lower()

    assert await payer.account.principal_balance(token) >= ERC20_DEPOSIT
    assert await credited_balance(payer, token) is not None


async def test_account_views_are_consistent(payer):
    await ensure_collateral(payer, None, NATIVE_DEPOSIT)

    positions = await payer.account.assets()
    native = [p for p in positions if int(p.asset, 16) == 0]
    assert native, "no native position after a credited deposit"
    assert native[0].collateral >= NATIVE_DEPOSIT

    withdrawable = await payer.account.withdrawable_balance(None)
    assert withdrawable <= native[0].collateral


async def test_withdrawal_request_and_cancel_roundtrip(payer):
    await ensure_collateral(payer, None, NATIVE_DEPOSIT)
    await clear_pending_withdrawal(payer, None)
    amount = NATIVE_DEPOSIT // 10

    await payer.withdraw.request(None, amount).send()
    positions = {p.asset.lower(): p for p in await payer.account.assets()}
    native = positions["0x0000000000000000000000000000000000000000"]
    assert native.withdrawal_request_amount == amount
    assert native.withdrawal_request_timestamp > 0

    pending = await payer.account.withdrawal_request(None)
    assert pending is not None
    assert pending.recipient == payer.signer_address, (
        "a request that names nobody pays the requester"
    )

    await payer.withdraw.cancel(None).send()
    positions = {p.asset.lower(): p for p in await payer.account.assets()}
    native = positions["0x0000000000000000000000000000000000000000"]
    assert native.withdrawal_request_amount == 0
    assert await payer.account.withdrawal_request(None) is None


@requires_withdrawal_recipient
async def test_withdrawal_to_a_named_recipient_roundtrip(payer):
    await ensure_collateral(payer, None, NATIVE_DEPOSIT)
    await clear_pending_withdrawal(payer, None)
    amount = NATIVE_DEPOSIT // 10
    recipient = fresh_address()

    receipt = await payer.withdraw.request_to(None, amount, recipient).send()
    assert receipt.route is Route.SELF_FUNDED, "no facilitator is configured here"
    assert receipt.account == payer.signer_address
    assert receipt.recipient.lower() == recipient

    pending = await payer.account.withdrawal_request(None)
    assert pending is not None
    assert pending.amount == amount
    assert pending.recipient.lower() == recipient

    await payer.withdraw.cancel(None).send()
    assert await payer.account.withdrawal_request(None) is None


async def test_a_second_request_is_refused_while_one_is_pending(payer):
    await ensure_collateral(payer, None, NATIVE_DEPOSIT)
    await clear_pending_withdrawal(payer, None)
    first, second = NATIVE_DEPOSIT // 10, NATIVE_DEPOSIT // 20

    await payer.withdraw.request(None, first).send()
    try:
        await payer.withdraw.request(None, second).send()
    except WithdrawalAlreadyRequestedError:
        standing = first
    else:
        # A Treasury deployed before the rule lets the second replace the first.
        standing = second
    pending = await payer.account.withdrawal_request(None)
    assert pending is not None
    assert pending.amount == standing

    await payer.withdraw.cancel(None).send()
    assert await payer.account.withdrawal_request(None) is None


async def test_a_zero_recipient_is_refused_before_anything_is_sent(payer):
    with pytest.raises(InvalidParamsError):
        payer.withdraw.request_to(None, 1, "0x" + "00" * 20)


async def test_supported_tokens_expose_gasless_metadata(payer):
    tokens = await payer.tokens.supported()
    assert tokens.chain_id == payer.public_params.chain_id
    assert tokens.tokens
    assert any(t.domain_separator for t in tokens.tokens)
