import gc

import pytest
from fourmica_sdk import SupportedTokenInfo
from x402 import x402ClientSync
from x402.schemas import (
    NoMatchingRequirementsError,
    PaymentPayload,
    PaymentRequired,
    PaymentRequirements,
    PaymentResponseContext,
    RecoveredResponseResult,
    ResourceInfo,
    SettleResponse,
)
from x402.schemas.v1 import PaymentRequirementsV1

from fourmica_x402.client_scheme import (
    FourMicaEvmScheme,
    _Payer,
    create_default_client_scheme,
)

pytest.importorskip("x402")
pytest.importorskip("fourmica_sdk")
pytest.importorskip("eth_account")

SUBJECT = "0x" + "42" * 32


class StubRequest:
    """Stands in for the SDK's ``PaymentRequest``, whose wire form x402 sends."""

    def __init__(self, wire):
        self.wire = wire

    def to_payload(self):
        return self.wire


class StubSigned:
    def __init__(self, wire):
        self.payload = StubRequest(wire)


def _wire(req_id, version):
    return {"payload": {"version": "v1", "req_id": hex(req_id)}, "signature": "0x", "v": version}


class StubFlow:
    def __init__(self):
        self.last_payment_required = None
        self.last_accepted = None
        self.req_ids = []
        self.fresh = 0
        self.failing = False

    async def sign_payment_v2(self, payment_required, accepted, *, req_id=None):
        self.last_payment_required = payment_required
        self.last_accepted = accepted
        self.req_ids.append(req_id)
        if self.failing:
            raise RuntimeError("wallet unavailable")
        if req_id is None:
            self.fresh += 1
            req_id = self.fresh
        return StubSigned(_wire(req_id, 2))

    async def sign_payment(self, requirements, *, req_id=None):
        self.req_ids.append(req_id)
        return StubSigned(_wire(req_id or 2, 1))


class StubPayment:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    async def active_cycle(self, asset=None):
        self.calls.append(("active_cycle", asset))

    async def checkpoint_active_cycle(self, asset=None):
        if self.fail:
            raise RuntimeError("core unreachable")
        self.calls.append(("checkpoint_active_cycle", asset))

    async def checkpoint_cycle(self, asset, cycle_id):
        self.calls.append(("checkpoint_cycle", asset, cycle_id))


class StubScheme(FourMicaEvmScheme):
    def __init__(self, private_key, payment=None, core_urls=None):
        super().__init__(private_key, core_urls)
        self.payment = payment or StubPayment()
        self.connected = []

    async def _connect(self, rpc_url: str):
        self.connected.append(rpc_url)
        return _Payer(flow=StubFlow(), payment=self.payment)


def test_create_payment_payload_v2():
    scheme = StubScheme("0x" + "1" * 64)
    req = PaymentRequirements(
        scheme="4mica-credit",
        network="eip155:11155111",
        asset="0xabc",
        amount="1",
        pay_to="0xdef",
        max_timeout_seconds=60,
        extra={
            "rpcUrl": "https://custom.rpc.example",
            "validation": {
                "validator": "eip155:11155111:0x4444444444444444444444444444444444444444",
                "subject": SUBJECT,
                "deadline": 1_700_000_600,
            },
            "resource": {
                "url": "https://api.example.com/premium",
                "description": "Premium dataset",
                "mimeType": "application/json",
            },
        },
    )
    payload = scheme.create_payment_payload(req)
    assert payload["v"] == 2
    assert payload["payload"]["req_id"] == "0x1"
    flow = scheme._payers["https://custom.rpc.example"].flow
    assert flow.last_payment_required.resource.url == "https://api.example.com/premium"
    assert flow.last_payment_required.resource.description == "Premium dataset"
    assert flow.last_accepted.extra["validation"]["subject"] == SUBJECT
    assert flow.last_accepted.extra["validation"]["deadline"] == 1_700_000_600


def test_create_payment_payload_v1():
    scheme = StubScheme("0x" + "1" * 64)
    req = PaymentRequirementsV1(
        scheme="4mica-credit",
        network="eip155:11155111",
        max_amount_required="1",
        resource="/",
        description=None,
        mime_type=None,
        pay_to="0xdef",
        max_timeout_seconds=60,
        asset="0xabc",
        output_schema=None,
        extra={},
    )
    payload = scheme.create_payment_payload(req)
    assert payload["v"] == 1
    assert payload["payload"]["req_id"] == "0x2"


def test_the_payers_own_core_wins_over_the_one_the_seller_names():
    scheme = StubScheme("0x" + "1" * 64, core_urls={"eip155:31337": "http://localhost:3000/"})
    req = PaymentRequirements(
        scheme="4mica-credit",
        network="eip155:31337",
        asset="0xabc",
        amount="1",
        pay_to="0xdef",
        max_timeout_seconds=60,
        extra={"rpcUrl": "https://seller.core.example/"},
    )

    scheme.create_payment_payload(req)
    scheme.create_payment_payload(req.model_copy(update={"extra": {}}))

    assert scheme.connected == ["http://localhost:3000/"]


def test_the_core_the_seller_names_wins_over_the_hosted_one():
    scheme = StubScheme("0x" + "1" * 64)
    req = PaymentRequirements(
        scheme="4mica-credit",
        network="eip155:84532",
        asset="0xabc",
        amount="1",
        pay_to="0xdef",
        max_timeout_seconds=60,
        extra={"rpcUrl": "https://seller.core.example/"},
    )

    scheme.create_payment_payload(req)
    scheme.create_payment_payload(req.model_copy(update={"extra": {}}))

    assert scheme.connected == ["https://seller.core.example/", SEPOLIA_CORE]


def test_create_payment_payload_v2_rejects_unknown_network_without_rpc():
    scheme = StubScheme("0x" + "1" * 64)
    req = PaymentRequirements(
        scheme="4mica-credit",
        network="eip155:137",
        asset="0xabc",
        amount="1",
        pay_to="0xdef",
        max_timeout_seconds=60,
        extra={},
    )

    with pytest.raises(ValueError, match="No RPC URL configured"):
        scheme.create_payment_payload(req)


def _paid(scheme, requirements):
    """Pays *requirements* once, so the scheme is connected to its core."""
    payload = scheme.create_payment_payload(requirements)
    return PaymentResponseContext(
        payment_payload=PaymentPayload(x402_version=2, accepted=requirements, payload=payload),
        requirements=requirements,
    )


def _refusal(reason, extra=None):
    return SettleResponse(
        success=False,
        error_reason=reason,
        transaction="",
        network="eip155:84532",
        extra=extra,
    )


BASE_SEPOLIA = PaymentRequirements(
    scheme="4mica-credit",
    network="eip155:84532",
    asset="0x2222222222222222222222222222222222222222",
    amount="1000",
    pay_to="0x1111111111111111111111111111111111111111",
    max_timeout_seconds=300,
)


def test_recovers_by_checkpointing_when_core_wants_one():
    scheme = StubScheme("0x" + "1" * 64)
    ctx = _paid(scheme, BASE_SEPOLIA)
    ctx.settle_response = _refusal("invalid_4mica_credit_checkpoint_required")

    on_payment_response = scheme.scheme_hooks["on_payment_response"]

    assert isinstance(on_payment_response(ctx), RecoveredResponseResult)
    assert scheme.payment.calls == [("checkpoint_active_cycle", BASE_SEPOLIA.asset)]


def _flow(scheme):
    (payer,) = scheme._payers.values()
    return payer.flow


def _refused(scheme, requirements, reason="invalid_4mica_credit_checkpoint_required"):
    ctx = _paid(scheme, requirements)
    ctx.settle_response = _refusal(reason)
    return ctx


def _req_id(payload):
    return int(payload["payload"]["req_id"], 16)


@pytest.mark.parametrize(
    "reason",
    ["invalid_4mica_credit_checkpoint_required", "invalid_4mica_credit_future_timestamp"],
)
def test_the_payment_signed_after_a_recovery_reuses_the_refused_ones_request_id(reason):
    scheme = StubScheme("0x" + "1" * 64)
    requirements = BASE_SEPOLIA.model_copy()
    ctx = _refused(scheme, requirements, reason)
    refused = _req_id(ctx.payment_payload.payload)

    assert isinstance(scheme.scheme_hooks["on_payment_response"](ctx), RecoveredResponseResult)
    retry = scheme.create_payment_payload(requirements)

    assert _req_id(retry) == refused
    assert _flow(scheme).req_ids == [None, refused]


def test_keeps_the_request_ids_of_concurrent_payments_for_the_same_requirements_apart():
    scheme = StubScheme("0x" + "1" * 64)
    first = BASE_SEPOLIA.model_copy()
    second = BASE_SEPOLIA.model_copy()
    first_ctx = _refused(scheme, first)
    second_ctx = _refused(scheme, second)

    scheme.scheme_hooks["on_payment_response"](first_ctx)
    scheme.scheme_hooks["on_payment_response"](second_ctx)
    scheme.create_payment_payload(second)
    scheme.create_payment_payload(first)

    assert _flow(scheme).req_ids == [None, None, 2, 1]


def test_does_not_give_a_pending_retry_id_to_another_payment_or_keep_one_never_retried():
    scheme = StubScheme("0x" + "1" * 64)
    requirements = BASE_SEPOLIA.model_copy()
    scheme.scheme_hooks["on_payment_response"](_refused(scheme, requirements))

    other = scheme.create_payment_payload(BASE_SEPOLIA.model_copy())
    del requirements
    gc.collect()

    assert _req_id(other) == 2
    assert _flow(scheme).req_ids == [None, None]
    assert scheme._retry_req_ids == {}


def test_keeps_the_retry_id_when_signing_the_retry_fails():
    scheme = StubScheme("0x" + "1" * 64)
    requirements = BASE_SEPOLIA.model_copy()
    scheme.scheme_hooks["on_payment_response"](_refused(scheme, requirements))

    _flow(scheme).failing = True
    with pytest.raises(RuntimeError, match="wallet unavailable"):
        scheme.create_payment_payload(requirements)
    _flow(scheme).failing = False
    retry = scheme.create_payment_payload(requirements)

    assert _req_id(retry) == 1
    assert _flow(scheme).req_ids == [None, 1, 1]


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"payload": {"req_id": "-0x1"}},
        {"payload": {"req_id": "12"}},
        {"payload": {"req_id": "0x1" + "0" * 64}},
    ],
)
def test_neither_recovers_nor_retries_a_refused_payment_without_a_valid_request_id(payload):
    scheme = StubScheme("0x" + "1" * 64)
    ctx = _refused(scheme, BASE_SEPOLIA.model_copy())
    ctx.payment_payload = PaymentPayload(x402_version=2, accepted=ctx.requirements, payload=payload)

    assert scheme.scheme_hooks["on_payment_response"](ctx) is None
    assert scheme.payment.calls == []


def test_leaves_success_and_unrecoverable_refusals_alone():
    scheme = StubScheme("0x" + "1" * 64)
    ctx = _paid(scheme, BASE_SEPOLIA)
    on_payment_response = scheme.scheme_hooks["on_payment_response"]

    ctx.settle_response = SettleResponse(success=True, transaction="", network="eip155:84532")
    assert on_payment_response(ctx) is None
    ctx.settle_response = _refusal("insufficient_funds")
    assert on_payment_response(ctx) is None
    assert scheme.payment.calls == []


def test_leaves_the_refusal_for_the_caller_when_the_checkpoint_fails():
    scheme = StubScheme("0x" + "1" * 64, StubPayment(fail=True))
    ctx = _paid(scheme, BASE_SEPOLIA)
    ctx.settle_response = _refusal("invalid_4mica_credit_checkpoint_required")

    assert scheme.scheme_hooks["on_payment_response"](ctx) is None


MAINNET_CORE = "https://base.api.4mica.io"
SEPOLIA_CORE = "https://base.sepolia.api.4mica.io"
ETHEREUM_SEPOLIA_CORE = "https://ethereum.sepolia.api.4mica.io"
ETHEREUM_CORE = "https://ethereum.api.4mica.io"


def _connect_failing_on(monkeypatch, failing_url):
    connected = []

    async def connect(self, rpc_url):
        if rpc_url.rstrip("/") == failing_url:
            raise RuntimeError("core unreachable")
        connected.append(rpc_url)
        return _Payer(flow=StubFlow(), payment=StubPayment())

    monkeypatch.setattr(FourMicaEvmScheme, "_connect", connect)
    return connected


def test_default_scheme_skips_a_default_network_whose_core_is_down(monkeypatch, caplog):
    connected = _connect_failing_on(monkeypatch, MAINNET_CORE)

    with caplog.at_level("WARNING"):
        create_default_client_scheme("0x" + "11" * 32)

    assert [url.rstrip("/") for url in connected] == [
        SEPOLIA_CORE,
        ETHEREUM_SEPOLIA_CORE,
        ETHEREUM_CORE,
    ]
    assert "eip155:8453" in caplog.text


def test_default_scheme_fails_when_a_core_the_caller_named_is_down(monkeypatch):
    _connect_failing_on(monkeypatch, "http://localhost:3000")

    with pytest.raises(RuntimeError, match="core unreachable"):
        create_default_client_scheme(
            "0x" + "11" * 32, core_urls={"eip155:31337": "http://localhost:3000"}
        )


KEY = "0x" + "11" * 32

# What a FourMica session in the same process, on Base mainnet, is set up with.
MAINNET_ENV = {
    "FOURMICA_NETWORK": "base",
    "FOURMICA_WALLET_PRIVATE_KEY": "0x" + "22" * 32,
    "FOURMICA_BEARER_TOKEN": "mainnet-token",
    "FOURMICA_CONTRACT_ADDRESS": "0x" + "c0" * 20,
    "FOURMICA_ETHEREUM_HTTP_RPC_URL": "https://mainnet.rpc.example",
    "FOURMICA_FACILITATOR_URL": "https://facilitator.example",
    "FOURMICA_AUTH_URL": "https://auth.example",
}


def _environment(monkeypatch, values):
    import os

    for name in list(os.environ):
        if name.startswith(("FOURMICA_", "4MICA_")):
            monkeypatch.delenv(name)
    for name, value in values.items():
        monkeypatch.setenv(name, value)


def test_a_payer_takes_nothing_from_an_environment_that_describes_another_core(
    monkeypatch,
):
    _environment(monkeypatch, MAINNET_ENV)
    cfg = FourMicaEvmScheme(KEY)._config(SEPOLIA_CORE)

    assert cfg.rpc_url == SEPOLIA_CORE
    assert cfg.wallet_private_key == KEY
    # Mainnet's contract, chain RPC and facilitator are not Sepolia's, and its
    # bearer token is not sent to Sepolia's core, nor Sepolia's sign-in to
    # mainnet's auth URL.
    assert cfg.contract_address is None
    assert cfg.ethereum_http_rpc_url is None
    assert cfg.facilitator_url is None
    assert cfg.bearer_token is None
    assert cfg.auth.auth_url == SEPOLIA_CORE


def test_the_payer_for_the_core_the_environment_describes_takes_its_settings(
    monkeypatch,
):
    _environment(monkeypatch, MAINNET_ENV)
    cfg = FourMicaEvmScheme(KEY)._config(MAINNET_CORE)

    assert cfg.rpc_url == MAINNET_CORE
    # The key the scheme was given still wins.
    assert cfg.wallet_private_key == KEY
    assert cfg.bearer_token == "mainnet-token"
    assert cfg.contract_address.lower() == "0x" + "c0" * 20
    assert cfg.ethereum_http_rpc_url == "https://mainnet.rpc.example"
    assert cfg.facilitator_url == "https://facilitator.example"


def test_an_environment_naming_no_core_describes_the_default_one(monkeypatch):
    from fourmica_sdk import ConfigBuilder

    _environment(monkeypatch, {"FOURMICA_BEARER_TOKEN": "token"})
    default_core = ConfigBuilder().wallet_private_key(KEY).build().rpc_url
    other_core = MAINNET_CORE if default_core.rstrip("/") == SEPOLIA_CORE else SEPOLIA_CORE
    scheme = FourMicaEvmScheme(KEY)

    assert scheme._config(default_core).bearer_token == "token"
    assert scheme._config(other_core).bearer_token is None


def test_a_self_hosted_core_takes_the_settings_of_the_rpc_url_that_names_it(
    monkeypatch,
):
    local = "http://localhost:3000"
    _environment(
        monkeypatch,
        {"FOURMICA_RPC_URL": local, "FOURMICA_CONTRACT_ADDRESS": "0x" + "c0" * 20},
    )
    scheme = FourMicaEvmScheme(KEY, core_urls={"eip155:31337": local})

    assert scheme._config(local).contract_address.lower() == "0x" + "c0" * 20
    # The same core, written with a trailing slash.
    assert scheme._config(local + "/").contract_address is not None
    assert scheme._config(SEPOLIA_CORE).contract_address is None


def test_each_payer_connects_with_its_own_core_and_the_given_key(monkeypatch):
    import asyncio
    from types import SimpleNamespace

    from fourmica_x402 import client_scheme

    configs = []

    token = SupportedTokenInfo(symbol="USDC", address="0x" + "22" * 20, decimals=6)

    async def tokens():
        return SimpleNamespace(tokens=[token])

    async def connect(cfg):
        configs.append(cfg)
        rpc = SimpleNamespace(get_supported_tokens=tokens)
        return SimpleNamespace(payment=StubPayment(), rpc=rpc)

    monkeypatch.setattr(client_scheme.FourMicaClient, "connect", connect)
    monkeypatch.setattr(client_scheme.X402Flow, "from_client", lambda client: StubFlow())
    _environment(monkeypatch, MAINNET_ENV)

    scheme = FourMicaEvmScheme(KEY)
    payer = asyncio.run(scheme._connect(SEPOLIA_CORE))
    asyncio.run(scheme._connect(MAINNET_CORE))

    sepolia, mainnet = configs
    assert (sepolia.rpc_url, mainnet.rpc_url) == (SEPOLIA_CORE, MAINNET_CORE)
    assert sepolia.wallet_private_key == mainnet.wallet_private_key == KEY
    assert (sepolia.bearer_token, mainnet.bearer_token) == (None, "mainnet-token")
    assert payer.tokens == (token,)


# What Base Sepolia's core lists at GET /core/tokens: Aave's test USDC, not the
# Circle USDC x402 knows for that chain.
AAVE_USDC = "0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f"
LISTED = (SupportedTokenInfo(symbol="USDC", address=AAVE_USDC, decimals=6),)


class ListingScheme(StubScheme):
    """A scheme whose core lists *tokens*."""

    def __init__(self, tokens=LISTED, **kwargs):
        super().__init__("0x" + "1" * 64, **kwargs)
        self.tokens = tokens

    async def _connect(self, rpc_url: str):
        self.connected.append(rpc_url)
        return _Payer(flow=StubFlow(), payment=self.payment, tokens=self.tokens)


def _offer(amount, asset=AAVE_USDC):
    requirements = PaymentRequirements(
        scheme="4mica-credit",
        network="eip155:84532",
        asset=asset,
        amount=amount,
        pay_to="0x1111111111111111111111111111111111111111",
        max_timeout_seconds=300,
    )
    return PaymentRequired(
        x402_version=2,
        resource=ResourceInfo(url="https://api.example.com/premium"),
        accepts=[requirements],
    )


def _buyer(scheme):
    """An x402 client with its default spend controls, as a user builds one."""
    client = x402ClientSync()
    client.register("eip155:84532", scheme)
    return client


def test_recognizes_the_tokens_core_lists_for_the_network():
    scheme = ListingScheme()

    assert scheme.find_default_asset(AAVE_USDC.lower(), "eip155:84532") == {
        "asset": AAVE_USDC,
        "decimals": 6,
        "symbol": "USDC",
    }
    assert scheme.find_default_asset("0x" + "33" * 20, "eip155:84532") is None
    assert scheme.find_default_asset(AAVE_USDC, "eip155:137") is None
    assert scheme.connected == ["https://base.sepolia.api.4mica.io"]


def test_default_spend_controls_pay_a_listed_token_under_the_cap():
    payload = _buyer(ListingScheme()).create_payment_payload(_offer("250000"))

    assert payload.accepted.asset == AAVE_USDC
    assert payload.payload["v"] == 2


def test_default_spend_controls_refuse_more_than_the_cap():
    with pytest.raises(NoMatchingRequirementsError, match="max_amount_per_payment"):
        _buyer(ListingScheme()).create_payment_payload(_offer("1000001"))


def test_default_spend_controls_refuse_an_asset_core_does_not_list():
    with pytest.raises(NoMatchingRequirementsError, match="allowed_assets"):
        _buyer(ListingScheme(tokens=())).create_payment_payload(_offer("1000"))


def test_recognizes_nothing_on_a_core_it_cannot_reach(monkeypatch, caplog):
    _connect_failing_on(monkeypatch, "https://base.sepolia.api.4mica.io")
    scheme = FourMicaEvmScheme("0x" + "11" * 32)

    with caplog.at_level("WARNING"):
        assert scheme.find_default_asset(AAVE_USDC, "eip155:84532") is None

    assert "eip155:84532" in caplog.text
