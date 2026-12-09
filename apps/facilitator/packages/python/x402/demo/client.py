import os

from dotenv import load_dotenv
from x402 import x402ClientSync
from x402.http.clients import x402_requests

from fourmica_x402.client_scheme import FourMicaEvmScheme

load_dotenv()

PRIVATE_KEY = os.getenv("PRIVATE_KEY")
if not PRIVATE_KEY or not PRIVATE_KEY.startswith("0x"):
    raise SystemExit("PRIVATE_KEY env var must be set and start with 0x")

API_URL = os.getenv("API_URL", "http://localhost:3000")
NETWORK = os.getenv("NETWORK", "eip155:11155111")
# A local dev stack's core, which lists its mock token; unset pays on the hosted core.
CORE_API_URL = os.getenv("CORE_API_URL")
ENDPOINT = f"{API_URL}/api/premium-data"

client = x402ClientSync()
core_urls = {NETWORK: CORE_API_URL} if CORE_API_URL else None
client.register(NETWORK, FourMicaEvmScheme(PRIVATE_KEY, core_urls=core_urls))

session = x402_requests(client)
response = session.get(ENDPOINT)
print("Status:", response.status_code)
print("Body:", response.text)
