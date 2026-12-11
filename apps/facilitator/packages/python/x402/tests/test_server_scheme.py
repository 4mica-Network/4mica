import pytest
from x402.schemas import PaymentRequirements

from fourmica_x402.constants import UnsupportedNetworkError
from fourmica_x402.server_scheme import FourMicaEvmScheme

pytest.importorskip("x402")


def test_parse_price_asset_amount_passthrough():
    scheme = FourMicaEvmScheme()
    price = {"amount": "123", "asset": "0xabc", "extra": {"k": "v"}}
    parsed = scheme.parse_price(price, "eip155:11155111")
    assert parsed.amount == "123"
    assert parsed.asset == "0xabc"
    assert parsed.extra == {"k": "v"}


def test_parse_price_accepts_a_validated_asset_amount():
    """x402 validates route configs into AssetAmount models before calling
    the scheme — a dict-priced route arrives here already parsed."""
    from x402.schemas import AssetAmount

    scheme = FourMicaEvmScheme()
    price = AssetAmount(amount="1000", asset="0xabc", extra={"rpcUrl": "http://core"})
    parsed = scheme.parse_price(price, "eip155:84532")
    assert parsed is price


def test_parse_price_money_default_conversion(monkeypatch):
    """A money price resolves to the stablecoin core lists for the network."""
    from fourmica_sdk import SupportedTokensResponse

    tokens = SupportedTokensResponse.from_rpc(
        {
            "chain_id": 84532,
            "tokens": [
                {"symbol": "USDT", "address": "0xusdt", "decimals": 6},
                {"symbol": "USDC", "address": "0xusdc", "decimals": 6},
            ],
        }
    )
    monkeypatch.setattr(FourMicaEvmScheme, "_load_supported_tokens", staticmethod(lambda _: tokens))
    scheme = FourMicaEvmScheme()
    parsed = scheme.parse_price("$0.10", "eip155:84532")
    assert parsed.amount == "100000"  # 0.10 USDC with 6 decimals
    assert parsed.asset == "0xusdc"
    assert parsed.extra == {}


def test_parse_price_unsupported_network():
    scheme = FourMicaEvmScheme()
    with pytest.raises(UnsupportedNetworkError):
        scheme.parse_price("$1.00", "eip155:137")


def test_enhance_payment_requirements_leaves_requirements_untouched():
    """A payer reads everything beyond the requirements from core, so there
    is nothing to inject."""
    scheme = FourMicaEvmScheme()
    req = PaymentRequirements(
        scheme="4mica-credit",
        network="eip155:11155111",
        asset="0xabc",
        amount="1",
        pay_to="0xdef",
        max_timeout_seconds=60,
        extra={"validation": {"validator": "v", "subject": "0x" + "11" * 32}},
    )
    result = scheme.enhance_payment_requirements(req, supported_kind={}, extensions=[])
    assert result.extra == {"validation": {"validator": "v", "subject": "0x" + "11" * 32}}
    assert "tabEndpoint" not in result.extra
