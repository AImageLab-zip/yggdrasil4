"""The LLM gateway (architecture §40): one model call per request, to the provider the operator
configured (`YGG_LLM_*`), for purposes the server defines (their system prompts and tools). Off
by default; prompts and answers are never logged or stored."""
