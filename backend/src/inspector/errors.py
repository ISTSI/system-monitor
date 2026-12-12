class DomainError(Exception):
    def __init__(self, code: str, message: str, status: int) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        # Only authorized services may populate the public details envelope.
        # The low-level SFTP layer records the failed path separately.
        self.details: dict[str, object] = {}
        self.source_path: str | None = None
