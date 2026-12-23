from .conftest import seed_worn


def test_whole_snapshot_in_socket_impact(client, setup):
    seed_worn(client,setup)
    url='/api/cycles/'+setup['cycle']['id']+'/socket-impact'
    assert client.get(url+'?types=legs').json()['worn']==1
