// FP30-FIX-02-isolation-hardening — a TEST FIXTURE ONLY (never a production
// launcher): a "helper" that accepts any argv and exits 0 with NO stdout. It is
// compiled by the isolation integration test to prove that a helper which exits 0
// but publishes no manifest is refused and ingests nothing (§10 item 2). It is
// never registered in any production registry and ships in no runtime path.
static class SandboxStub
{
    static int Main(string[] args)
    {
        return 0;
    }
}
