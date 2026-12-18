from dataclasses import dataclass

@dataclass(frozen=True)
class Principal:
    user_id: str
    scopes: frozenset[str]

POLICY = {
    "get_order":    {"scope": "orders:read",  "approval": False},
    "refund_order": {"scope": "orders:write", "approval": True},
    "send_email":   {"scope": "email:send",   "approval": True},
}

def authorize(principal: Principal, tool: str, args: dict, confirm) -> None:
    rule = POLICY.get(tool)
    if rule is None:
        raise PermissionError(f"tool {tool!r} not allowed")           # default deny
    if rule["scope"] not in principal.scopes:
        raise PermissionError(f"missing scope {rule['scope']}")
    if tool == "refund_order" and not order_belongs_to(principal.user_id, args["order_id"]):
        raise PermissionError("order belongs to another user")        # object-level check
    if rule["approval"] and not confirm(tool, args):                   # show exact action to a human
        raise PermissionError("not approved")

def order_belongs_to(user_id: str, order_id: str) -> bool:
    ...  # query your database; never trust the model's claim about ownership
