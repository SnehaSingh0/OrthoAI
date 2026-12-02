# OrthoAI Architecture Diagram

The approved three-tier architecture is retained. The application layer selects among provider adapters and uses one RAG pipeline for cloud and local models.

## Application Architecture

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
~~~mermaid
flowchart TD
    subgraph Presentation["Presentation Layer"]
        ChatUi["React chat, history, voice"]
        ModelUi["Model selection"]
    end
    subgraph Application["Application Layer"]
        Api["Node.js and Express API"]
        Safety["Orthopedic policy and safety"]
        Rag["Shared RAG pipeline"]
        Manager["Common AI Model Manager"]
        GeminiAdapter["Gemini Provider Adapter"]
        OpenAIAdapter["OpenAI Provider Adapter"]
        OllamaAdapter["Ollama Provider Adapter"]
    end
    subgraph Data["Data Layer"]
        Postgres[("PostgreSQL with pgvector")]
        ChatData["Users, conversations, messages"]
        Knowledge["Documents, chunks, embeddings"]
        Sources["Message to chunk source links"]
    end
    subgraph Providers["Model Services"]
        Gemini["Gemini API"]
        OpenAI["OpenAI API"]
        Ollama["Local Ollama service"]
    end

    ChatUi -->|"chat and voice requests"| Api
    ModelUi -->|"provider choice"| Api
    Api -->|"validate and apply policy"| Safety
    Safety -->|"orthopedic request"| Rag
    Rag -->|"retrieve relevant chunks"| Postgres
    Postgres -->|"retrieved context and sources"| Rag
    Rag -->|"context plus conversation"| Manager
    Manager -->|"select provider"| GeminiAdapter
    Manager -->|"select provider"| OpenAIAdapter
    Manager -->|"select provider"| OllamaAdapter
    GeminiAdapter -->|"generate response"| Gemini
    OpenAIAdapter -->|"generate response"| OpenAI
    OllamaAdapter -->|"generate response"| Ollama
    Gemini -->|"answer"| GeminiAdapter
    OpenAI -->|"answer"| OpenAIAdapter
    Ollama -->|"answer"| OllamaAdapter
    GeminiAdapter -->|"normalized response"| Manager
    OpenAIAdapter -->|"normalized response"| Manager
    OllamaAdapter -->|"normalized response"| Manager
    Manager -->|"answer and actual model"| Api
    Api -->|"save conversation and messages"| ChatData
    Api -->|"save response source links"| Sources
    ChatData -->|"read and write"| Postgres
    Knowledge -->|"store vectors and metadata"| Postgres
    Sources -->|"link message to chunks"| Postgres
~~~

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
|---|---|---|---|
| Presentation | React, JavaScript | To be selected | Chat, model selection, history, and browser voice controls |
| Application | Node.js, Express, JavaScript | To be selected | API, shared safety policy, RAG orchestration, and model selection |
| Data | PostgreSQL with pgvector | To be selected | User/chat data, knowledge chunks, embeddings, and source links |
| Model services | Gemini, OpenAI, Ollama | To be configured | Cloud or local text generation through provider adapters |

### Data Storage & External Services

PostgreSQL stores application records and knowledge chunks; `pgvector` stores and searches chunk embeddings. The application uses one adapter per LLM provider, while the shared RAG pipeline retrieves context independently of the selected provider.

### Key Architectural Decisions

- Provider-specific API details stay inside adapters behind the common AI Model Manager.
- The same RAG retrieval and source-linking flow serves Gemini, OpenAI, and Ollama.
- The three approved tiers remain Presentation, Application, and Data.

## Component Relationships

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
~~~mermaid
flowchart LR
    subgraph ComponentsPresentation["Presentation"]
        cChat["Chat interface"]
        cModel["Model selector"]
        cVoice["Voice controls"]
    end
    subgraph ComponentsApplication["Application"]
        cRoutes["Express routes"]
        cSafety["Orthopedic safety policy"]
        cRag["Shared RAG pipeline"]
        cManager["AI Model Manager"]
        cGemini["Gemini adapter"]
        cOpenAI["OpenAI adapter"]
        cOllama["Ollama adapter"]
    end
    subgraph ComponentsData["Data"]
        cRepo["PostgreSQL data access"]
        cVector["pgvector retrieval"]
    end

    cChat -->|"chat requests"| cRoutes
    cModel -->|"provider selection"| cRoutes
    cVoice -->|"transcribed text and playback"| cChat
    cRoutes -->|"apply shared rules"| cSafety
    cSafety -->|"eligible query"| cRag
    cRag -->|"search chunks"| cVector
    cVector -->|"context and chunk ids"| cRag
    cRag -->|"request and context"| cManager
    cManager -->|"selected provider"| cGemini
    cManager -->|"selected provider"| cOpenAI
    cManager -->|"selected provider"| cOllama
    cGemini -->|"normalized response"| cManager
    cOpenAI -->|"normalized response"| cManager
    cOllama -->|"normalized response"| cManager
    cRoutes -->|"load and save messages"| cRepo
    cRag -->|"save source links"| cRepo
    cRepo -->|"read embeddings"| cVector
~~~

### Component Inventory

| Component | Layer | Type | Responsibility |
|---|---|---|---|
| Chat interface | Presentation | React UI | Displays conversation, assistant playback, and available sources |
| Model selector | Presentation | React UI | Lets the user choose a configured, available provider |
| Voice controls | Presentation | Browser capability | Captures speech and plays assistant responses |
| Express routes | Application | API routes | Validates requests and coordinates application services |
| Orthopedic safety policy | Application | Service | Applies shared orthopedic scope and safety rules |
| Shared RAG pipeline | Application | Service | Retrieves relevant chunks and prepares context and source links |
| AI Model Manager | Application | Service | Selects a provider adapter and normalizes its response |
| Gemini adapter | Application | Provider adapter | Communicates with Gemini |
| OpenAI adapter | Application | Provider adapter | Communicates with OpenAI |
| Ollama adapter | Application | Provider adapter | Communicates with a local Ollama service |
| PostgreSQL data access | Data | Repository | Stores users, conversations, messages, documents, chunks, and source links |
| pgvector retrieval | Data | Vector search | Searches knowledge chunk embeddings |
